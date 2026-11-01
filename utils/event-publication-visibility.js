const EVENT_PUBLICATION_VISIBILITY_CONDITION = `EXISTS (
  SELECT 1
  FROM event_approved_proposal_documents event_document
  INNER JOIN organization_documents approved_document
    ON approved_document.id = event_document.document_id
   AND approved_document.organization_id = event_document.organization_id
  WHERE event_document.event_id = e.id
    AND event_document.organization_id = e.organization_id
    AND approved_document.archived_at IS NULL
)`;

module.exports = { EVENT_PUBLICATION_VISIBILITY_CONDITION };
