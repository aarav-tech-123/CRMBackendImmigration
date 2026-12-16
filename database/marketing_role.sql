-- Adds the "Marketing" role: a user who can only use the Meta Leads panel.
-- Safe to re-run. Replaces the CHECK constraint on Users.role (whatever it is named).
DECLARE @drop NVARCHAR(MAX) = N'';
SELECT @drop += N'ALTER TABLE dbo.Users DROP CONSTRAINT ' + QUOTENAME(name) + N';'
FROM sys.check_constraints
WHERE parent_object_id = OBJECT_ID('dbo.Users') AND definition LIKE '%[[]role]%' AND definition NOT LIKE '%Marketing%';
EXEC (@drop);
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id = OBJECT_ID('dbo.Users') AND definition LIKE '%Marketing%')
    ALTER TABLE dbo.Users ADD CONSTRAINT CK_Users_Role
        CHECK ([role] IN ('SuperAdmin', 'Manager', 'Agent', 'Admin', 'Marketing'));
GO
