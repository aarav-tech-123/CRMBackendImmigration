-- Document categories, the lead documents table and the document types for them.
-- Run once on the CRM database. Safe to re-run: nothing is deleted, types are
-- matched by document_code.
--
-- DocumentTypes.category says where a type is offered:
--   Lead             -> upload on a lead (Lead > Documents)
--   Case             -> upload on a case's Documents tab
--   Payment Invoice  -> upload on a case's Documents tab, grouped as invoices

IF COL_LENGTH('dbo.DocumentTypes', 'category') IS NULL
    ALTER TABLE dbo.DocumentTypes
        ADD category NVARCHAR(30) NOT NULL CONSTRAINT DF_DocumentTypes_category DEFAULT N'Case';
GO

IF OBJECT_ID('dbo.LeadDocuments') IS NULL
CREATE TABLE dbo.LeadDocuments (
    lead_document_id   INT IDENTITY(1,1) PRIMARY KEY,
    lead_id            INT NOT NULL CONSTRAINT FK_LeadDocuments_Lead REFERENCES dbo.Leads(lead_id),
    document_type_id   INT NOT NULL CONSTRAINT FK_LeadDocuments_Type REFERENCES dbo.DocumentTypes(document_type_id),
    document_name      NVARCHAR(255) NOT NULL,
    original_file_name NVARCHAR(255) NOT NULL,
    stored_file_name   NVARCHAR(255) NOT NULL,
    file_path          NVARCHAR(500) NOT NULL,
    file_extension     VARCHAR(20) NULL,
    file_size          INT NULL,
    version_number     INT NOT NULL DEFAULT 1,
    remarks            NVARCHAR(MAX) NULL,
    uploaded_by        INT NULL,
    uploaded_at        DATETIME NOT NULL DEFAULT GETDATE()
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_LeadDocuments_lead')
    CREATE INDEX IX_LeadDocuments_lead ON dbo.LeadDocuments (lead_id);
GO

DECLARE @types TABLE (code VARCHAR(50), name NVARCHAR(255), description NVARCHAR(500), category NVARCHAR(30));
INSERT INTO @types VALUES
 ('CV',                       N'CV',                         N'Applicant CV / resume',                     N'Lead'),
 ('PASSPORT_COPY',            N'Scanned Passport Copy',      N'Scanned copy of the passport',              N'Lead'),
 ('EDUCATION_CERTIFICATE',    N'Education Certificate',      N'Education certificates / degree and transcripts', N'Lead'),
 ('WORK_EXPERIENCE',          N'Work Experience',            N'Work experience letters / proof',           N'Lead'),
 ('CLIENT_PROFILE_ASSESSMENT',N'Client Profile Assessment',  N'Signed client profile assessment',          N'Case'),
 ('PCE',                      N'PCE',                        N'PCE',                                       N'Case'),
 ('PCE_CONTRACT',             N'PCE Contract',               N'PCE contract',                              N'Case'),
 ('EE_CONTRACT',              N'EE Contract',                N'Express Entry contract',                    N'Case'),
 ('PCE_INVOICE',              N'PCE Invoice',                N'PCE payment invoice',                       N'Payment Invoice'),
 ('EEP_INVOICE',              N'EEP Invoice',                N'EEP payment invoice',                       N'Payment Invoice'),
 ('ITA_INVOICE',              N'ITA Invoice',                N'ITA payment invoice',                       N'Payment Invoice'),
 ('PNP_INVOICE',              N'PNP Invoice',                N'PNP payment invoice',                       N'Payment Invoice');

-- Types that already exist keep their name; they only get their category.
UPDATE d SET d.category = t.category
FROM dbo.DocumentTypes d JOIN @types t ON t.code = d.document_code;

INSERT INTO dbo.DocumentTypes (document_code, document_name, description, is_active, created_at, category)
SELECT t.code, t.name, t.description, 1, GETDATE(), t.category
FROM @types t
WHERE NOT EXISTS (SELECT 1 FROM dbo.DocumentTypes d WHERE d.document_code = t.code);
GO
