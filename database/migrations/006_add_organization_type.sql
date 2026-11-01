-- Migration to add organization_type column to organizations table
-- This column classifies the organization as central, college, or campus council.
-- It is NOT NULL and defaults to 'college_council' for existing rows.

ALTER TABLE organizations
  ADD COLUMN organization_type VARCHAR(50) NOT NULL DEFAULT 'college_council';

-- Optional: Update existing demo organizations to appropriate type if needed.
-- (No changes required for demo data.)
