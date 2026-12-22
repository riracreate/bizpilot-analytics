# BizPilot development guide

BizPilot is a single-user, industry-independent web application. The current milestone is Phase 3: CSV upload and data processing. Keep each change focused on the requested feature.

- Explain the relevant concept in plain English. Trace an input through the files you change and give the learner a way to verify the result.
- Keep business calculations on the server. The React client in web/src displays data from the FastAPI routes in server. Keep secrets and raw business data out of version control.
- Use npm run dev for the local stack. Run npm run build for frontend changes and npm test for API changes. With the local database running, LIVE_DB=1 npm test also exercises the actual SQL connection.
- Report observed results, skipped checks and assumptions. Finish with one short exercise or interview question when teaching.
