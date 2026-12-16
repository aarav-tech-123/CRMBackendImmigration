-- Meta Leads panel: which Meta lead form belongs to which CRM campaign.
-- Run once on the CRM database (after campaign_setup_schema.sql and meta_leads_schema.sql).
-- Safe to re-run. It only adds one table; Leads is not changed.
--
-- A campaign can have many forms; a form belongs to exactly one campaign.
-- Leads from a form that is not listed here are kept in Meta_Leads_Staging as
-- 'Unmapped' (nothing is lost) and are imported as soon as the form is added.

IF OBJECT_ID('dbo.Meta_Form_Mappings') IS NULL
CREATE TABLE dbo.Meta_Form_Mappings (
    mapping_id  INT IDENTITY(1,1) PRIMARY KEY,
    campaign_id INT NOT NULL CONSTRAINT FK_MetaFormMap_Campaign REFERENCES dbo.Campaigns(campaign_id),
    form_id     NVARCHAR(50) NOT NULL CONSTRAINT UQ_MetaFormMap_form UNIQUE,
    form_name   NVARCHAR(255) NULL,
    created_at  DATETIME NOT NULL DEFAULT GETDATE()
);
GO
