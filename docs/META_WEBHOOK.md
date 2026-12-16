# Meta Lead Ads webhook

New leads from Facebook / Instagram lead forms arrive in real time.

    Meta -> POST /api/v1/meta/webhook -> Graph API (full lead) -> Meta_Leads_Staging
         -> usp_ImportMetaLeads -> Leads

## What happens to each lead

- Checked against existing leads: same Meta lead id, same phone (mobile or work, last 10
  digits) or same email. A match is not imported again. If the same person submits
  with a different Meta id, a note is added to their existing lead.
- New leads get: status NA, no assignee, source "Meta Ads", the campaign and country
  from `META_CAMPAIGN_MAP`, and the form-filled time as the lead date. Dropdown answers
  (e.g. `british_columbia`) are matched to the campaign's options (`British Columbia`).
- Meta campaigns whose name does not contain `META_CAMPAIGN_NAME_FILTER` are ignored.

## Environment variables (server `.env`)

The names must match exactly.

| Variable | What |
|---|---|
| `META_APP_SECRET` | App secret: used to check each request really came from Meta |
| `META_VERIFY_TOKEN` | Any long random string; typed into Meta when saving the callback URL |
| `META_PAGE_ACCESS_TOKEN` | Long-lived Page access token (permissions: `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata`) |
| `META_CAMPAIGN_NAME_FILTER` | Default `canucks`. Comma-separated; empty accepts every campaign (use only for Meta's test tool) |
| `META_CAMPAIGN_MAP` | Default `canada=CANADA`. `keyword=CAMPAIGN_CODE` pairs matched against the Meta campaign and form name |
| `META_GRAPH_VERSION` | Default `v21.0`. Set to a current Graph API version |
| `META_APP_ID` | Not read by the code (only needed when creating tokens in Meta) |

## Meta setup

1. developers.facebook.com -> your app -> Webhooks -> choose **Page** -> Subscribe:
   Callback URL `https://<public-domain>/api/v1/meta/webhook`, Verify token = `META_VERIFY_TOKEN`.
2. Subscribe to the **leadgen** field.
3. Subscribe the app to the Page: `POST /{page-id}/subscribed_apps?subscribed_fields=leadgen`
   with the Page access token.
4. Business Settings -> Integrations -> Leads Access: give the app access to the Page's leads.
5. The app must be in **Live** mode for real leads.
6. Test with Meta's Lead Ads Testing Tool. Test leads have no campaign, so set
   `META_CAMPAIGN_NAME_FILTER=` (empty) while testing, then put it back.

## Database

`database/meta_leads_schema.sql` creates the staging table and `usp_ImportMetaLeads`
(safe to re-run). To update only the procedure, run its `CREATE OR ALTER PROCEDURE` batch.

## Checking it

- `GET /api/v1/meta/leads/staging?status=Error|Duplicate|Pending|Inserted` (SuperAdmin / Manager)
- `POST /api/v1/meta/leads/process` re-runs anything left Pending.

## Meta Leads panel (SuperAdmin → Meta Leads)

- **Setup:** run `database/meta_panel_schema.sql` once (creates `Meta_Form_Mappings`).
- **Forms decide the campaign.** Add a Meta form ID to a campaign in the panel; its new leads land in that campaign
  (a campaign can have many forms, a form belongs to one campaign).
- **Unknown forms are held, not lost.** A lead from a form no campaign uses is saved as `Unmapped`. Adding the form to a
  campaign imports those leads straight away.
- **Duplicates** (same phone or email, or the same Meta lead) are not added again; the table shows which lead they matched
  and a note is left on that lead.
- Once the table exists, `META_CAMPAIGN_NAME_FILTER` and `META_CAMPAIGN_MAP` are no longer used.
- Optional `META_PAGE_ID`: the panel finds the Page from the token if it is not set.
