-- Countries, campaigns and per-campaign lead fields (SQL Server).
-- Run once against the CRM database BEFORE using the Campaigns page.
-- Safe to re-run. It adds three tables; it does not change dbo.Leads.
--
-- A lead belongs to a campaign through Leads.campaign_type = Campaigns.code.
-- Field answers are stored in Leads.rebuttals under CampaignFields.field_key.

IF OBJECT_ID('dbo.Countries') IS NULL
CREATE TABLE dbo.Countries (
    country_id  INT IDENTITY(1,1) PRIMARY KEY,
    name        NVARCHAR(100) NOT NULL CONSTRAINT UQ_Countries_name UNIQUE,
    is_active   BIT NOT NULL DEFAULT 1,
    created_at  DATETIME NOT NULL DEFAULT GETDATE()
);

IF OBJECT_ID('dbo.Campaigns') IS NULL
CREATE TABLE dbo.Campaigns (
    campaign_id INT IDENTITY(1,1) PRIMARY KEY,
    country_id  INT NOT NULL CONSTRAINT FK_Campaigns_Country REFERENCES dbo.Countries(country_id),
    name        NVARCHAR(100) NOT NULL,
    code        NVARCHAR(50) NOT NULL CONSTRAINT UQ_Campaigns_code UNIQUE,  -- never changes
    is_active   BIT NOT NULL DEFAULT 1,
    created_at  DATETIME NOT NULL DEFAULT GETDATE()
);

-- Per-campaign names for the standard fields, as JSON {"mobile_number":"WhatsApp"}
IF COL_LENGTH('dbo.Campaigns', 'standard_labels') IS NULL
ALTER TABLE dbo.Campaigns ADD standard_labels NVARCHAR(MAX) NULL;

IF OBJECT_ID('dbo.CampaignFields') IS NULL
CREATE TABLE dbo.CampaignFields (
    field_id    INT IDENTITY(1,1) PRIMARY KEY,
    campaign_id INT NOT NULL CONSTRAINT FK_CampaignFields_Campaign REFERENCES dbo.Campaigns(campaign_id),
    field_key   NVARCHAR(100) NOT NULL,          -- key in Leads.rebuttals; never changes
    label       NVARCHAR(150) NOT NULL,
    field_type  VARCHAR(20) NOT NULL,
    options     NVARCHAR(MAX) NULL,              -- JSON array, for dropdown / multi_select
    is_required BIT NOT NULL DEFAULT 0,
    sort_order  INT NOT NULL DEFAULT 0,
    is_active   BIT NOT NULL DEFAULT 1,          -- 0 = deleted (answers are kept)
    created_at  DATETIME NOT NULL DEFAULT GETDATE(),
    CONSTRAINT UQ_CampaignFields_key UNIQUE (campaign_id, field_key)
);
GO

/* ---- Seed from the leads already in the CRM, so they stay linked ---- */

INSERT INTO dbo.Countries (name)
SELECT v.name
FROM (
    SELECT DISTINCT LTRIM(RTRIM(campaign_country)) AS name FROM dbo.Leads
     WHERE LTRIM(RTRIM(ISNULL(campaign_country, ''))) <> ''
    UNION SELECT N'Canada'
    UNION SELECT N'United Kingdom'
    UNION SELECT N'Unspecified'
) v
WHERE NOT EXISTS (SELECT 1 FROM dbo.Countries c WHERE c.name = v.name);

;WITH codes AS (
    SELECT DISTINCT campaign_type AS code FROM dbo.Leads
     WHERE LTRIM(RTRIM(ISNULL(campaign_type, ''))) <> ''
    UNION SELECT N'CANADA'
)
INSERT INTO dbo.Campaigns (country_id, name, code)
SELECT
    co.country_id,
    CASE c.code WHEN 'UK' THEN N'UK' WHEN 'BASIC' THEN N'Basic'
                WHEN 'SPECIAL_HEALTHCARE' THEN N'Special Healthcare'
                WHEN 'CANADA' THEN N'Canada' ELSE c.code END,
    c.code
FROM codes c
JOIN dbo.Countries co ON co.name = ISNULL(
    -- the country most of this campaign's leads already have
    (SELECT TOP 1 LTRIM(RTRIM(L.campaign_country)) FROM dbo.Leads L
      WHERE L.campaign_type = c.code AND LTRIM(RTRIM(ISNULL(L.campaign_country, ''))) <> ''
      GROUP BY LTRIM(RTRIM(L.campaign_country)) ORDER BY COUNT(*) DESC),
    CASE WHEN c.code IN ('CANADA', 'SPECIAL_HEALTHCARE') THEN N'Canada'
         WHEN c.code = 'UK' THEN N'United Kingdom' ELSE N'Unspecified' END)
WHERE NOT EXISTS (SELECT 1 FROM dbo.Campaigns x WHERE x.code = c.code);

-- Keep the Province dropdown the Canada campaign already had.
INSERT INTO dbo.CampaignFields (campaign_id, field_key, label, field_type, options, sort_order)
SELECT campaign_id, 'province', N'Province', 'dropdown',
       N'["Alberta","British Columbia","Manitoba","New Brunswick","Newfoundland and Labrador","Northwest Territories","Nova Scotia","Nunavut","Ontario","Prince Edward Island","Quebec","Saskatchewan","Yukon"]',
       1
FROM dbo.Campaigns c
WHERE c.code = 'CANADA'
  AND NOT EXISTS (SELECT 1 FROM dbo.CampaignFields f WHERE f.campaign_id = c.campaign_id AND f.field_key = 'province');
