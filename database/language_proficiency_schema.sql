-- Language proficiency + ECA additions to the Client Profile.
-- Run once against the ImmigrationCRM database BEFORE deploying the matching
-- backend/frontend changes (the Education endpoints now read eca_approved).

-- 1. ECA approval flag on each education record (Yes/No; NULL = not answered)
IF COL_LENGTH('LeadEducation', 'eca_approved') IS NULL
    ALTER TABLE LeadEducation ADD eca_approved BIT NULL;
GO

-- 2. English Language Proficiency (one row per lead)
IF OBJECT_ID('LeadEnglishProficiency', 'U') IS NULL
CREATE TABLE LeadEnglishProficiency (
    english_proficiency_id INT IDENTITY(1,1) PRIMARY KEY,
    lead_id                INT NOT NULL,
    test_taken             BIT NULL,                 -- "Have you appeared for your English test?" Yes/No
    test_name              NVARCHAR(50) NULL,        -- CELPIP | IELTS General | PTE Core
    listening_score        DECIMAL(4,1) NULL,
    reading_score          DECIMAL(4,1) NULL,
    writing_score          DECIMAL(4,1) NULL,
    speaking_score         DECIMAL(4,1) NULL,
    created_at             DATETIME2 NOT NULL DEFAULT GETDATE(),
    updated_at             DATETIME2 NOT NULL DEFAULT GETDATE(),
    CONSTRAINT FK_LeadEnglishProficiency_Leads FOREIGN KEY (lead_id) REFERENCES Leads(lead_id),
    CONSTRAINT UQ_LeadEnglishProficiency_Lead UNIQUE (lead_id)
);
GO

-- 3. French Language Proficiency (one row per lead)
IF OBJECT_ID('LeadFrenchProficiency', 'U') IS NULL
CREATE TABLE LeadFrenchProficiency (
    french_proficiency_id INT IDENTITY(1,1) PRIMARY KEY,
    lead_id               INT NOT NULL,
    speaks_french         BIT NULL,                  -- "Do you speak French?"
    test_taken            BIT NULL,                  -- "Have you appeared for your French test?" (only if speaks_french)
    created_at            DATETIME2 NOT NULL DEFAULT GETDATE(),
    updated_at            DATETIME2 NOT NULL DEFAULT GETDATE(),
    CONSTRAINT FK_LeadFrenchProficiency_Leads FOREIGN KEY (lead_id) REFERENCES Leads(lead_id),
    CONSTRAINT UQ_LeadFrenchProficiency_Lead UNIQUE (lead_id)
);
GO
