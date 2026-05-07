import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import setCookieParser from "set-cookie-parser";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, ".env") });

const BASE_URL = process.env.TMS_BASE_URL ?? "http://tms.dvcqg.click:8080";
const DEFAULT_TIME_ZONE = process.env.TMS_TIME_ZONE ?? "Asia/Ho_Chi_Minh";

function requireEnv(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function buildCookieHeader(cookieJar) {
  return Object.entries(cookieJar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

function mergeSetCookie(cookieJar, setCookieValues) {
  if (!setCookieValues) return;
  // Node fetch may expose multiple Set-Cookie values as:
  // - an array (undici getSetCookie())
  // - a single combined header string (comma-separated, with Expires=... containing commas)
  const values = Array.isArray(setCookieValues)
    ? setCookieValues
    : setCookieParser.splitCookiesString(String(setCookieValues));

  const parsed = setCookieParser.parse(values, { map: true });
  for (const [name, c] of Object.entries(parsed)) {
    cookieJar[name] = c.value;
  }
}

async function httpGet(path, { cookieJar, headers } = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "GET",
    headers: {
      ...(cookieJar && Object.keys(cookieJar).length
        ? { Cookie: buildCookieHeader(cookieJar) }
        : {}),
      ...(headers ?? {}),
    },
    redirect: "manual",
  });

  mergeSetCookie(
    cookieJar ?? {},
    res.headers.getSetCookie?.() ?? res.headers.get("set-cookie")
  );
  return res;
}

async function httpPostForm(path, { cookieJar, form, headers } = {}) {
  const body = new URLSearchParams(form).toString();
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      ...(cookieJar && Object.keys(cookieJar).length
        ? { Cookie: buildCookieHeader(cookieJar) }
        : {}),
      ...(headers ?? {}),
    },
    body,
    redirect: "manual",
  });

  mergeSetCookie(
    cookieJar ?? {},
    res.headers.getSetCookie?.() ?? res.headers.get("set-cookie")
  );
  return res;
}

function extractCsrfTokenFromHtml(html) {
  // Laravel form token: <input type="hidden" name="_token" value="...">
  const m = html.match(/name="_token"\s+value="([^"]+)"/);
  return m?.[1] ?? null;
}

function getTodayDdMmYyyy() {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: DEFAULT_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  // en-GB yields "dd/mm/yyyy"
  return fmt.format(new Date());
}

async function login({ username, password, cookieJar }) {
  const loginPage = await httpGet("/login", { cookieJar });
  const loginHtml = await loginPage.text();
  const csrf = extractCsrfTokenFromHtml(loginHtml);
  if (!csrf) throw new Error("Could not extract CSRF token from /login HTML");

  const res = await httpPostForm("/login", {
    cookieJar,
    headers: {
      Origin: BASE_URL,
      Referer: `${BASE_URL}/login`,
    },
    form: {
      _token: csrf,
      username,
      password,
    },
  });

  // Many Laravel apps redirect (302) on success.
  if (![200, 302, 303].includes(res.status)) {
    const text = await res.text();
    throw new Error(`Login failed: HTTP ${res.status}\n${text.slice(0, 500)}`);
  }

  return { csrf };
}

async function createTimesheet({
  username,
  password,
  date, // DD/MM/YYYY
  hours,
  title,
  content,
  projectId = "4",
  stageId = "103",
}) {
  const cookieJar = {};
  await login({ username, password, cookieJar });

  // IMPORTANT: after login, Laravel often regenerates session => CSRF token changes.
  // So we must fetch the create page to extract the *current* CSRF token.
  const createPage = await httpGet(`/tms/create?date=${encodeURIComponent(date)}`, {
    cookieJar,
    headers: {
      Referer: `${BASE_URL}/tms`,
    },
  });

  if (![200, 302, 303].includes(createPage.status)) {
    const text = await createPage.text();
    throw new Error(`Failed to load /tms/create: HTTP ${createPage.status}\n${text.slice(0, 500)}`);
  }

  // If still redirected to login, cookieJar/auth is not valid.
  const location = createPage.headers.get("location");
  if (location && location.includes("/login")) {
    throw new Error(`Not authenticated (redirected to ${location})`);
  }

  const createHtml = await createPage.text();
  const csrf = extractCsrfTokenFromHtml(createHtml);
  if (!csrf) throw new Error("Could not extract CSRF token from /tms/create HTML");

  const res = await httpPostForm("/tms/store", {
    cookieJar,
    headers: {
      Origin: BASE_URL,
      Referer: `${BASE_URL}/tms/create?date=${encodeURIComponent(date)}`,
    },
    form: {
      _token: csrf,
      tms_date: date,
      "hours[]": String(hours),
      "deadline[]": "",
      "title[]": title,
      "project[]": String(projectId),
      "stage[]": String(stageId),
      "content[]": content,
      "meeting_id[]": "0",
      "redmine_issues_id[]": "0",
      "redmine_logtime_id[]": "0",
      "redmine_type[]": "1",
      "answer_for[]": "0",
      "source_type[]": "0",
    },
  });

  const text = await res.text();
  return {
    status: res.status,
    // return a snippet; full HTML can be huge
    bodyPreview: text.slice(0, 2000),
  };
}

const server = new Server(
  { name: "tms-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "timesheet_create",
      description:
        "Login and create 1 timesheet row (hours/title/content). Other fields fixed unless overridden.",
      inputSchema: {
        type: "object",
        properties: {
          date: {
            type: "string",
            description:
              'DD/MM/YYYY (e.g. 04/05/2026). Optional: omit or use "today" to use current date (Asia/Ho_Chi_Minh by default).',
          },
          hours: { type: ["string", "number"] },
          title: { type: "string" },
          content: { type: "string" },
          projectId: { type: "string", default: "4" },
          stageId: { type: "string", default: "103" }
        },
        required: ["hours", "title", "content"]
      }
    }
  ]
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  if (req.params.name !== "timesheet_create") {
    throw new Error(`Unknown tool: ${req.params.name}`);
  }

  const args = req.params.arguments ?? {};
  const rawDate = args.date === undefined ? "" : String(args.date);
  const date =
    !rawDate || rawDate.toLowerCase() === "today" ? getTodayDdMmYyyy() : rawDate;
  const hours = args.hours;
  const title = String(args.title ?? "");
  const content = String(args.content ?? "");

  if (hours === undefined || !title || !content) {
    throw new Error("Missing required args: hours, title, content");
  }

  const username = requireEnv("TMS_USERNAME");
  const password = requireEnv("TMS_PASSWORD");

  const result = await createTimesheet({
    username,
    password,
    date,
    hours,
    title,
    content,
    projectId: args.projectId ? String(args.projectId) : "4",
    stageId: args.stageId ? String(args.stageId) : "103",
  });

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(result, null, 2),
      },
    ],
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);

