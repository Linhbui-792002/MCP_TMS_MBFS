# tms-mcp

Local MCP server (Node.js) to automate creating a Timesheet row on a Laravel TMS site by:

1) `GET /login` to get CSRF + cookies
2) `POST /login`
3) `POST /tms/store`

## Setup

```bash
cd tms-mcp
npm i
cp .env.example .env
```

Edit `.env` and set:

- `TMS_USERNAME`
- `TMS_PASSWORD`
- (optional) `TMS_BASE_URL`

## Run

```bash
npm start
```

This server uses MCP stdio transport (it’s meant to be launched by Cursor as an MCP server).

## Tool

### `timesheet_create`

Creates **one** row (only these change):

- `hours[]`
- `title[]`
- `content[]`

Input:

- `date` (DD/MM/YYYY)
- `hours`
- `title`
- `content`
- optional `projectId` (default `4`)
- optional `stageId` (default `103`)

