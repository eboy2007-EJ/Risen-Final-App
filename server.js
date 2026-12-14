require("dotenv").config();
const http = require("node:http");
const path = require("node:path");
const {
  createHash,
  createHmac,
  randomInt,
  randomBytes,
  scrypt,
  timingSafeEqual
} = require("node:crypto");
const { readFile } = require("node:fs/promises");
const { Resend } = require("resend");

const HOST = process.env.HOST || (
  process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1"
);
const PORT = Number(process.env.PORT) || 3000;
const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;
const PASSWORD_HASH_LENGTH = 64;
const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;
const PASSWORD_RESET_MESSAGE = "If an account exists for this email, a password reset code has been sent.";
const MAX_PASSPORT_SIZE = 10 * 1024 * 1024;
const PASSPORT_TYPES = new Map([
  ["image/jpeg", { matches: (file) =>
    file.length >= 3 && file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff }],
  ["image/png", { matches: (file) =>
    file.length >= 8 && file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }],
  ["image/gif", { matches: (file) =>
    file.length >= 6 && ["GIF87a", "GIF89a"].includes(file.toString("ascii", 0, 6)) }],
  ["image/webp", { matches: (file) =>
    file.length >= 12 && file.toString("ascii", 0, 4) === "RIFF" && file.toString("ascii", 8, 12) === "WEBP" }],
  ["image/bmp", { matches: (file) =>
    file.length >= 2 && file[0] === 0x42 && file[1] === 0x4d }],
  ["image/avif", { matches: (file) =>
    file.length >= 12 && file.toString("ascii", 4, 8) === "ftyp" &&
      ["avif", "avis"].includes(file.toString("ascii", 8, 12)) }]
]);
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI;
const googleCallbackPath = "/auth/google/callback";
let googleOAuthConfigured = false;
let supabaseBaseUrl;
let supabaseProjectUrl;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the server environment.");
}

if (GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && GOOGLE_REDIRECT_URI) {
  const redirectUri = new URL(GOOGLE_REDIRECT_URI);
  const isLocalHttp = redirectUri.protocol === "http:" &&
    ["localhost", "127.0.0.1"].includes(redirectUri.hostname);
  if (redirectUri.protocol !== "https:" && !isLocalHttp) {
    throw new Error("GOOGLE_REDIRECT_URI must use HTTPS.");
  }
  if (redirectUri.pathname !== googleCallbackPath) {
    throw new Error(`GOOGLE_REDIRECT_URI must use ${googleCallbackPath}.`);
  }
  googleOAuthConfigured = true;
}

function supabaseErrorMessage(error) {
  if (error.status === 401 || error.status === 403) {
    return "Supabase rejected the server request. Check the project URL, service-role key, and table permissions.";
  }
  if (
    ["42703", "42P01", "PGRST204", "PGRST205"].includes(error.code) ||
    /column .* does not exist|could not find .* column|table .* does not exist/i.test(error.detail)
  ) {
    return "The Supabase database schema is missing a required column or table. Run supabase-schema.sql in the Supabase SQL Editor, then restart the server.";
  }
  return `Online account data request failed (HTTP ${error.status}). Check the Supabase setup and try again.`;
}

try {
  const parsedUrl = new URL(SUPABASE_URL);
  const isLocalHttp = parsedUrl.protocol === "http:" &&
    (parsedUrl.hostname === "localhost" || parsedUrl.hostname === "127.0.0.1");
  if (parsedUrl.protocol !== "https:" && !isLocalHttp) {
    throw new Error("SUPABASE_URL must use HTTPS.");
  }
  supabaseProjectUrl = `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/$/, "")}`;
  supabaseBaseUrl = `${supabaseProjectUrl}/rest/v1`;
} catch (error) {
  throw new Error(`Invalid SUPABASE_URL: ${error.message}`);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class SupabaseError extends Error {
  constructor(status, code, detail) {
    super("Supabase request failed.");
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

function sendJson(response, status, data, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers
  });
  response.end(JSON.stringify(data));
}

async function supabaseRequest(resource, { method = "GET", body, prefer } = {}) {
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    Accept: "application/json"
  };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (prefer) {
    headers.Prefer = prefer;
  }

  let response;
  try {
    response = await fetch(`${supabaseBaseUrl}/${resource}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
  } catch (error) {
    console.error("Supabase connection failed:", error);
    throw new HttpError(503, "Online account data is unavailable. Please try again.");
  }

  if (!response.ok) {
    let errorBody = null;
    try {
      errorBody = await response.json();
    } catch {
      console.error(`Supabase returned a non-JSON error with status ${response.status}.`);
    }
    const code = errorBody && typeof errorBody.code === "string" ? errorBody.code : "";
    const detail = errorBody && typeof errorBody.message === "string" ? errorBody.message : "";
    if (response.status !== 409) {
      console.error(
        `Supabase request failed with status ${response.status}${code ? ` (${code})` : ""}.`
      );
    }
    throw new SupabaseError(response.status, code, detail);
  }
  if (response.status === 204 || prefer && prefer.includes("return=minimal")) {
    return null;
  }

  try {
    return await response.json();
  } catch {
    throw new HttpError(502, "Online account data returned an invalid response.");
  }
}

async function supabaseStorageRequest(objectPath, { method, body, contentType } = {}) {
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/");
  const headers = {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`
  };
  if (contentType) {
    headers["Content-Type"] = contentType;
    headers["x-upsert"] = "true";
  }

  let response;
  try {
    response = await fetch(
      `${supabaseProjectUrl}/storage/v1/object/passports/${encodedPath}`,
      { method, headers, body }
    );
  } catch (error) {
    console.error("Supabase Storage connection failed:", error.message);
    throw new HttpError(503, "Passport storage is unavailable. Please try again.");
  }

  if (!response.ok) {
    let errorBody = null;
    try {
      errorBody = await response.json();
    } catch {
      console.error(`Supabase Storage returned a non-JSON error with status ${response.status}.`);
    }

    const errorDetails = errorBody && [
      errorBody.message,
      errorBody.error,
      errorBody.statusCode
    ].filter((value) => typeof value === "string").join(" ");
    const missingBucket = /\bbucket\b.*\b(not found|does not exist)\b/i.test(errorDetails || "");
    const missingObject = method === "GET" && (
      response.status === 404 ||
      /object not found|no such key/i.test(errorDetails || "")
    );
    const code = errorBody && typeof errorBody.error === "string" ? errorBody.error : "";
    console.error(
      `Supabase Storage request failed with status ${response.status}${code ? ` (${code})` : ""}.`
    );
    if (missingBucket) {
      throw new HttpError(
        503,
        "Passport storage is not configured. Run supabase-schema.sql in the Supabase SQL Editor."
      );
    }
    if (missingObject) {
      return new Response(null, { status: 404 });
    }
    throw new HttpError(
      502,
      "Passport storage request failed. Check the Supabase Storage setup and server key."
    );
  }
  return response;
}

async function readPassportImage(request) {
  const contentType = (request.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  const imageType = PASSPORT_TYPES.get(contentType);
  if (!imageType) {
    throw new HttpError(415, "Choose a JPEG, PNG, GIF, WebP, BMP, or AVIF picture.");
  }

  const declaredLength = Number(request.headers["content-length"]);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PASSPORT_SIZE) {
    throw new HttpError(413, "Passport pictures must be 10 MB or smaller.");
  }

  let total = 0;
  let tooLarge = false;
  const chunks = [];
  for await (const chunk of request) {
    total += chunk.length;
    if (total > MAX_PASSPORT_SIZE) {
      tooLarge = true;
    } else if (!tooLarge) {
      chunks.push(chunk);
    }
  }
  if (tooLarge) {
    throw new HttpError(413, "Passport pictures must be 10 MB or smaller.");
  }
  if (total === 0) {
    throw new HttpError(400, "Choose a picture to upload.");
  }

  const file = Buffer.concat(chunks, total);
  if (!imageType.matches(file)) {
    throw new HttpError(415, "The selected file is not a supported picture.");
  }
  return { file, contentType };
}

function accountQueryByMatric(matric, columns) {
  const escapedMatric = matric.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const query = new URLSearchParams({
    select: columns,
    matric: `eq."${escapedMatric}"`,
    limit: "1"
  });
  return `accounts?${query}`;
}

function accountQueryByEmail(email, columns) {
  const query = new URLSearchParams({
    select: columns,
    email: `eq.${email}`,
    limit: "1"
  });
  return `accounts?${query}`;
}

function normalizeEmail(value) {
  if (typeof value !== "string") {
    throw new HttpError(400, "Enter a valid email address.");
  }
  const email = value.trim().toLowerCase();
  if (
    email.length > 254 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

function validDateOfBirth(value) {
  if (value === "") {
    return true;
  }
  if (!/^\d{8}$/.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

async function readJsonBody(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] || "")) {
    throw new HttpError(415, "Send the request as JSON.");
  }

  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 16 * 1024) {
      throw new HttpError(413, "Request is too large.");
    }
    chunks.push(chunk);
  }

  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid JSON request.");
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Invalid request.");
  }
  return body;
}

function validateCredentials(body) {
  if (
    typeof body.password !== "string" ||
    body.password.length === 0
  ) {
    throw new HttpError(400, "Enter your email and password.");
  }
  return {
    email: normalizeEmail(body.email),
    password: body.password
  };
}

function derivePassword(password, salt) {
  return new Promise((resolve, reject) => {
    scrypt(
      password,
      salt,
      PASSWORD_HASH_LENGTH,
      { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, derivedKey) => {
        if (error) {
          reject(error);
        } else {
          resolve(derivedKey);
        }
      }
    );
  });
}

async function createSessionCookie(matric, name, rememberMe) {
  const sessionId = randomBytes(32).toString("hex");
  const maxAge = rememberMe ? 30 * 24 * 60 * 60 : 8 * 60 * 60;
  const cookieMaxAge = rememberMe ? `; Max-Age=${maxAge}` : "";
  const expiredSessions = new URLSearchParams({
    expires_at: `lte.${new Date().toISOString()}`
  });
  await supabaseRequest(`sessions?${expiredSessions}`, {
    method: "DELETE",
    prefer: "return=minimal"
  });
  await supabaseRequest("sessions", {
    method: "POST",
    body: {
      session_hash: createHash("sha256").update(sessionId).digest("hex"),
      matric,
      name,
      expires_at: new Date(Date.now() + maxAge * 1000).toISOString()
    },
    prefer: "return=minimal"
  });
  const isProduction = process.env.NODE_ENV === "production";
  const secure = isProduction ? "; Secure" : "";
  const sameSite = isProduction ? "None" : "Lax";
  return `session=${sessionId}; HttpOnly; SameSite=${sameSite}; Path=/${cookieMaxAge}${secure}`;
}

function clearSessionCookie() {
  const isProduction = process.env.NODE_ENV === "production";
  const secure = isProduction ? "; Secure" : "";
  const sameSite = isProduction ? "None" : "Lax";
  return `session=; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=0${secure}`;
}

async function checkAccount(request, response) {
  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  const accounts = await supabaseRequest(accountQueryByEmail(email, "email"));
  const exists = Array.isArray(accounts) && accounts.length > 0;
  sendJson(response, 200, {
    exists,
    message: exists ? "Email already exists, please login" : ""
  });
}

async function signUp(request, response) {
  const body = await readJsonBody(request);
  const credentials = validateCredentials(body);
  if (
    typeof body.matric !== "string" ||
    body.matric.trim().length === 0 ||
    body.matric.length > 25
  ) {
    throw new HttpError(400, "Enter a valid matric number (maximum 25 characters).");
  }
  const matric = body.matric.trim();
  if (typeof body.name !== "string" || body.name.length === 0) {
    throw new HttpError(400, "Enter your name.");
  }
  const profile = {
    sex: body.sex === undefined ? "" : body.sex,
    lga: body.lga === undefined ? "" : body.lga,
    state_of_origin: body.stateOfOrigin === undefined ? "" : body.stateOfOrigin,
    date_of_birth: body.dateOfBirth === undefined ? "" : body.dateOfBirth
  };
  if (Object.values(profile).some((value) => typeof value !== "string")) {
    throw new HttpError(400, "Provide valid profile details.");
  }
  if (!["", "Female", "Male", "Other", "Prefer not to say"].includes(profile.sex)) {
    throw new HttpError(400, "Select a valid sex option.");
  }
  if (!validDateOfBirth(profile.date_of_birth)) {
    throw new HttpError(400, "Enter a valid date of birth in YYYYMMDD format.");
  }
  const salt = randomBytes(16);
  const passwordHash = await derivePassword(credentials.password, salt);
  let inserted;
  try {
    inserted = await supabaseRequest("accounts", {
      method: "POST",
      body: {
        matric,
        email: credentials.email,
        name: body.name,
        ...profile,
        salt: salt.toString("hex"),
        password_hash: passwordHash.toString("hex"),
        created_at: new Date().toISOString()
      },
      prefer: "return=representation"
    });
  } catch (error) {
    if (error instanceof SupabaseError && error.status === 409) {
      const emailAccounts = await supabaseRequest(
        accountQueryByEmail(credentials.email, "email")
      );
      if (Array.isArray(emailAccounts) && emailAccounts.length > 0) {
        sendJson(response, 409, { message: "Email already exists, please login" });
      } else {
        const matricAccounts = await supabaseRequest(
          accountQueryByMatric(matric, "matric")
        );
        if (Array.isArray(matricAccounts) && matricAccounts.length > 0) {
          sendJson(response, 409, { message: "Matric number already exists." });
        } else {
          sendJson(response, 409, { message: "Email already exists, please login" });
        }
      }
      return;
    }
    throw error;
  }
  if (
    !Array.isArray(inserted) ||
    inserted.length !== 1 ||
    inserted[0].matric !== matric ||
    inserted[0].email !== credentials.email ||
    inserted[0].name !== body.name
  ) {
    throw new HttpError(502, "Account could not be confirmed by the online database.");
  }

  sendJson(response, 201, {
    message: "Account created.",
    name: body.name,
    email: credentials.email,
    matric,
    sex: profile.sex,
    lga: profile.lga,
    stateOfOrigin: profile.state_of_origin,
    dateOfBirth: profile.date_of_birth
  }, {
    "Set-Cookie": await createSessionCookie(matric, body.name, false)
  });
}

function getSessionId(request) {
  const cookie = request.headers.cookie || "";
  const sessionCookie = cookie.split(";").map((part) => part.trim())
    .find((part) => part.startsWith("session="));
  return sessionCookie ? sessionCookie.slice("session=".length) : "";
}

async function getCurrentSession(request) {
  const sessionId = getSessionId(request);
  if (!/^[a-f0-9]{64}$/.test(sessionId)) {
    return null;
  }
  const sessionHash = createHash("sha256").update(sessionId).digest("hex");
  const query = new URLSearchParams({
    select: "matric,name,expires_at",
    session_hash: `eq.${sessionHash}`,
    expires_at: `gt.${new Date().toISOString()}`,
    limit: "1"
  });
  const results = await supabaseRequest(`sessions?${query}`);
  return Array.isArray(results) ? results[0] || null : null;
}

async function logIn(request, response) {
  const body = await readJsonBody(request);
  const credentials = validateCredentials(body);
  const accounts = await supabaseRequest(
    accountQueryByEmail(credentials.email, "matric,email,name,salt,password_hash,created_at")
  );
  const account = Array.isArray(accounts) ? accounts[0] : null;
  const salt = account ? Buffer.from(account.salt, "hex") : Buffer.alloc(16, 0x5a);
  const passwordHash = await derivePassword(credentials.password, salt);
  const expectedHash = account ? Buffer.from(account.password_hash, "hex") : Buffer.alloc(0);
  const matches = expectedHash.length === passwordHash.length &&
    timingSafeEqual(expectedHash, passwordHash);

  if (!account) {
    sendJson(response, 401, { message: "Invalid email or password." });
    return;
  }
  if (!matches) {
    sendJson(response, 401, { message: "incorrect password" });
    return;
  }

  const rememberMe = body.rememberMe === true;
  sendJson(response, 200, {
    message: "Login successful.",
    name: account.name || "",
    email: account.email,
    matric: account.matric
  }, {
    "Set-Cookie": await createSessionCookie(account.matric, account.name || "", rememberMe)
  });
}

function getCookieValue(request, name) {
  const cookie = (request.headers.cookie || "").split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return cookie ? cookie.slice(name.length + 1) : "";
}

function clearGoogleOAuthStateCookie() {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `google_oauth_state=; HttpOnly; SameSite=Lax; Path=${googleCallbackPath}; Max-Age=0${secure}`;
}

function redirectGoogleAuthResult(response, result) {
  response.writeHead(302, {
    Location: `/?google_auth=${encodeURIComponent(result)}`,
    "Cache-Control": "no-store",
    "Set-Cookie": clearGoogleOAuthStateCookie()
  });
  response.end();
}

function googleOAuthNotConfigured(response) {
  if (!googleOAuthConfigured) {
    sendJson(response, 503, {
      message: "Google sign-in is not configured. Check GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI."
    });
    return true;
  }
  return false;
}

function startGoogleSignIn(request, response) {
  if (googleOAuthNotConfigured(response)) return;
  const state = randomBytes(32).toString("hex");
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  const authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorizationUrl.searchParams.set("client_id", GOOGLE_CLIENT_ID);
  authorizationUrl.searchParams.set("redirect_uri", GOOGLE_REDIRECT_URI);
  authorizationUrl.searchParams.set("response_type", "code");
  authorizationUrl.searchParams.set("scope", "openid profile email");
  authorizationUrl.searchParams.set("access_type", "offline");
  authorizationUrl.searchParams.set("state", state);

  response.writeHead(302, {
    Location: authorizationUrl.toString().replace(/\+/g, "%20"),
    "Cache-Control": "no-store",
    "Set-Cookie": `google_oauth_state=${state}; HttpOnly; SameSite=Lax; Path=${googleCallbackPath}; Max-Age=300${secure}`
  });
  response.end();
}

async function googleFetchJson(url, options, operation) {
  let googleResponse;
  try {
    googleResponse = await fetch(url, options);
  } catch (error) {
    console.error(`Google ${operation} fetch failed:`, error);
    throw new HttpError(502, `Google ${operation} request failed.`);
  }

  let responseText;
  try {
    responseText = await googleResponse.text();
  } catch (error) {
    console.error(`Google ${operation} response could not be read:`, {
      status: googleResponse.status,
      error
    });
    throw new HttpError(502, `Google ${operation} response could not be read.`);
  }

  let data;
  try {
    data = JSON.parse(responseText);
  } catch (error) {
    console.error(`Google ${operation} returned invalid JSON:`, {
      status: googleResponse.status,
      responseBody: googleResponse.ok ? undefined : responseText,
      error
    });
    throw new HttpError(502, `Google ${operation} returned an invalid response.`);
  }

  if (!googleResponse.ok) {
    console.error(`Google ${operation} rejected the request:`, {
      status: googleResponse.status,
      response: data
    });
    throw new HttpError(502, `Google ${operation} request was rejected.`);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    console.error(`Google ${operation} returned an unexpected response.`, {
      status: googleResponse.status
    });
    throw new HttpError(502, `Google ${operation} returned an unexpected response.`);
  }
  return data;
}

function validateGoogleAccountRecord(account, email, source, requireEmailMatric = false) {
  if (
    !account ||
    typeof account.matric !== "string" ||
    !account.matric ||
    (requireEmailMatric && account.matric !== email) ||
    typeof account.email !== "string" ||
    normalizeEmail(account.email) !== email ||
    typeof account.name !== "string"
  ) {
    console.error("Supabase returned an incomplete Google account record:", {
      source,
      hasMatric: typeof account?.matric === "string" && account.matric.length > 0,
      matricMatchesEmail: account?.matric === email,
      hasEmail: typeof account?.email === "string",
      hasName: typeof account?.name === "string" && Boolean(account.name)
    });
    throw new HttpError(502, "Google account details could not be confirmed by Supabase.");
  }
  return account;
}

async function findOrCreateGoogleAccount(userInfo) {
  const email = normalizeEmail(userInfo.email);
  const accountColumns = "matric,email,name,first_name,last_name,job_title,timezone";
  let accounts = await supabaseRequest(
    accountQueryByEmail(email, accountColumns)
  );
  if (Array.isArray(accounts) && accounts.length > 0) {
    return validateGoogleAccountRecord(accounts[0], email, "email lookup");
  }

  const displayName = typeof userInfo.name === "string" && userInfo.name.trim()
    ? userInfo.name.trim()
    : email.split("@")[0];
  const nameParts = displayName.split(/\s+/);
  const firstName = typeof userInfo.given_name === "string" && userInfo.given_name.trim()
    ? userInfo.given_name.trim()
    : nameParts[0] || "";
  const lastName = typeof userInfo.family_name === "string" && userInfo.family_name.trim()
    ? userInfo.family_name.trim()
    : nameParts.slice(1).join(" ");
  const salt = randomBytes(16);
  const passwordHash = await derivePassword(
    randomBytes(32).toString("base64url"),
    salt
  );

  let inserted;
  try {
    inserted = await supabaseRequest("accounts", {
      method: "POST",
      body: {
        matric: email,
        email,
        name: displayName,
        first_name: firstName,
        last_name: lastName,
        salt: salt.toString("hex"),
        password_hash: passwordHash.toString("hex"),
        created_at: new Date().toISOString()
      },
      prefer: "return=representation"
    });
  } catch (error) {
    console.error("Supabase Google account INSERT failed:", {
      status: error?.status,
      code: error?.code,
      detail: error?.detail,
      message: error?.message,
      stack: error?.stack
    });
    if (error instanceof SupabaseError && error.status === 409) {
      accounts = await supabaseRequest(accountQueryByEmail(email, accountColumns));
      if (Array.isArray(accounts) && accounts.length > 0) {
        return validateGoogleAccountRecord(accounts[0], email, "duplicate-email lookup");
      }
    }
    throw error;
  }

  if (!Array.isArray(inserted) || inserted.length !== 1) {
    console.error("Supabase Google account INSERT returned an unexpected result:", {
      resultType: Array.isArray(inserted) ? "array" : typeof inserted,
      rowCount: Array.isArray(inserted) ? inserted.length : null
    });
    throw new HttpError(502, "Google account could not be confirmed by Supabase.");
  }
  return validateGoogleAccountRecord(inserted[0], email, "insert result", true);
}

async function finishGoogleSignIn(request, response, url) {
  if (googleOAuthNotConfigured(response)) return;
  if (url.searchParams.has("error")) {
    console.error("Google authorization was rejected:", {
      error: url.searchParams.get("error"),
      description: url.searchParams.get("error_description")
    });
    redirectGoogleAuthResult(response, "cancelled");
    return;
  }

  const states = url.searchParams.getAll("state");
  const cookieState = getCookieValue(request, "google_oauth_state");
  const queryState = states.length === 1 ? states[0] : "";
  const cookieBytes = Buffer.from(cookieState);
  const queryBytes = Buffer.from(queryState);
  if (
    !/^[a-f0-9]{64}$/.test(cookieState) ||
    !/^[a-f0-9]{64}$/.test(queryState) ||
    cookieBytes.length !== queryBytes.length ||
    !timingSafeEqual(cookieBytes, queryBytes)
  ) {
    redirectGoogleAuthResult(response, "invalid-state");
    return;
  }

  const code = url.searchParams.get("code");
  if (!code) {
    console.error("Google OAuth callback did not include an authorization code.");
    redirectGoogleAuthResult(response, "failed");
    return;
  }

  response.setHeader("Set-Cookie", clearGoogleOAuthStateCookie());
  try {
    const tokenData = await googleFetchJson(
      "https://oauth2.googleapis.com/token",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Accept: "application/json"
        },
        body: new URLSearchParams({
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: GOOGLE_REDIRECT_URI,
          grant_type: "authorization_code",
          code
        }).toString()
      },
      "token exchange"
    );
    if (typeof tokenData.access_token !== "string" || !tokenData.access_token) {
      console.error("Google token exchange response did not contain an access token.", {
        responseFields: Object.keys(tokenData)
      });
      throw new HttpError(502, "Google did not return an access token.");
    }

    const userInfo = await googleFetchJson(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        headers: {
          Authorization: `Bearer ${tokenData.access_token}`,
          Accept: "application/json"
        }
      },
      "user profile"
    );
    if (userInfo.verified_email !== true) {
      redirectGoogleAuthResult(response, "unverified");
      return;
    }

    const email = normalizeEmail(userInfo.email);
    const account = await findOrCreateGoogleAccount({ ...userInfo, email });
    const sessionCookie = await createSessionCookie(
      account.matric,
      account.name || userInfo.name || email,
      false
    );
    response.writeHead(302, {
      Location: `/?login_success=${encodeURIComponent(email)}`,
      "Cache-Control": "no-store",
      "Set-Cookie": [sessionCookie, clearGoogleOAuthStateCookie()]
    });
    response.end();
  } catch (error) {
    console.error("Google OAuth callback failed:", {
      error,
      message: error?.message,
      stack: error?.stack,
      status: error?.status,
      code: error?.code,
      detail: error?.detail
    });
    redirectGoogleAuthResult(response, "failed");
  }
}

function createPasswordResetCodeHash(email, code) {
  return createHmac("sha256", SUPABASE_SERVICE_ROLE_KEY)
    .update(`${email}:${code}`)
    .digest("hex");
}

async function requestPasswordReset(request, response) {
  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  if (!resend) {
    throw new HttpError(503, "Password reset email is not configured. Set RESEND_API_KEY in the server environment.");
  }
  const accounts = await supabaseRequest(accountQueryByEmail(email, "email"));
  if (!Array.isArray(accounts) || accounts.length === 0) {
    sendJson(response, 200, { message: PASSWORD_RESET_MESSAGE });
    return;
  }

  const now = new Date();
  const recentRequestQuery = new URLSearchParams({
    email: `eq.${email}`,
    created_at: `gt.${new Date(now.getTime() - PASSWORD_RESET_COOLDOWN_MS).toISOString()}`,
    select: "token_hash",
    limit: "1"
  });
  const recentRequests = await supabaseRequest(`password_resets?${recentRequestQuery}`);
  if (Array.isArray(recentRequests) && recentRequests.length > 0) {
    sendJson(response, 200, { message: PASSWORD_RESET_MESSAGE });
    return;
  }

  const expiredTokens = new URLSearchParams({
    expires_at: `lte.${now.toISOString()}`
  });
  await supabaseRequest(`password_resets?${expiredTokens}`, {
    method: "DELETE",
    prefer: "return=minimal"
  });
  const previousTokens = new URLSearchParams({ email: `eq.${email}` });
  await supabaseRequest(`password_resets?${previousTokens}`, {
    method: "DELETE",
    prefer: "return=minimal"
  });

  const code = String(randomInt(0, 1000000)).padStart(6, "0");
  const tokenHash = createPasswordResetCodeHash(email, code);
  const expiresAt = new Date(now.getTime() + PASSWORD_RESET_TTL_MS).toISOString();
  await supabaseRequest("password_resets", {
    method: "POST",
    body: {
      token_hash: tokenHash,
      email,
      expires_at: expiresAt,
      created_at: now.toISOString(),
      attempts: 0
    },
    prefer: "return=minimal"
  });

  try {
    const result = await resend.emails.send({
      from: "onboarding@resend.dev",
      to: email,
      subject: "Password Reset Code",
      html: "<p>Your code is: " + code + "</p>"
    });
    if (result.error) {
      const sendError = new Error("Resend API request failed.");
      sendError.code = result.error.name || "ResendError";
      sendError.statusCode = result.error.statusCode;
      throw sendError;
    }
  } catch (error) {
    console.error(
      `Password reset email delivery failed${error.code ? ` (${error.code})` : ""}.`
    );
    const tokenQuery = new URLSearchParams({ token_hash: `eq.${tokenHash}` });
    try {
      await supabaseRequest(`password_resets?${tokenQuery}`, {
        method: "DELETE",
        prefer: "return=minimal"
      });
    } catch (cleanupError) {
      console.error("Could not remove the unused password reset token:", cleanupError.message);
    }
    throw new HttpError(502, "Password reset email could not be sent. Check the Resend API key and sender configuration.");
  }

  sendJson(response, 200, { message: PASSWORD_RESET_MESSAGE });
}

async function confirmPasswordReset(request, response) {
  const body = await readJsonBody(request);
  const email = normalizeEmail(body.email);
  if (typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
    throw new HttpError(400, "Enter the 6-digit password reset code.");
  }
  if (typeof body.password !== "string" || body.password.length < 8) {
    throw new HttpError(400, "Choose a password with at least 8 characters.");
  }

  const now = new Date().toISOString();
  const resetQuery = new URLSearchParams({
    email: `eq.${email}`,
    expires_at: `gt.${now}`,
    select: "token_hash,email,attempts",
    order: "created_at.desc",
    limit: "1"
  });
  const resets = await supabaseRequest(`password_resets?${resetQuery}`);
  const reset = Array.isArray(resets) ? resets[0] : null;
  const submittedHash = Buffer.from(createPasswordResetCodeHash(email, body.code), "hex");
  const storedHash = reset && typeof reset.token_hash === "string"
    ? Buffer.from(reset.token_hash, "hex")
    : Buffer.alloc(0);
  const codeMatches = reset &&
    storedHash.length === submittedHash.length &&
    timingSafeEqual(storedHash, submittedHash);

  if (!codeMatches) {
    if (reset) {
      const attempts = Number.isInteger(reset.attempts) && reset.attempts >= 0
        ? reset.attempts
        : 0;
      const attemptQuery = new URLSearchParams({
        token_hash: `eq.${reset.token_hash}`,
        attempts: `eq.${attempts}`
      });
      if (attempts + 1 >= PASSWORD_RESET_MAX_ATTEMPTS) {
        await supabaseRequest(`password_resets?${attemptQuery}`, {
          method: "DELETE",
          prefer: "return=minimal"
        });
      } else {
        await supabaseRequest(`password_resets?${attemptQuery}`, {
          method: "PATCH",
          body: { attempts: attempts + 1 },
          prefer: "return=minimal"
        });
      }
    }
    sendJson(response, 400, { message: "This password reset code is invalid or expired." });
    return;
  }

  const accountResults = await supabaseRequest(
    accountQueryByEmail(reset.email, "email,matric")
  );
  const account = Array.isArray(accountResults) ? accountResults[0] : null;
  if (!account) {
    sendJson(response, 400, { message: "This password reset code is invalid or expired." });
    return;
  }

  const consumeQuery = new URLSearchParams({
    token_hash: `eq.${reset.token_hash}`,
    expires_at: `gt.${now}`,
    attempts: `lt.${PASSWORD_RESET_MAX_ATTEMPTS}`,
    select: "token_hash"
  });
  const consumed = await supabaseRequest(`password_resets?${consumeQuery}`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!Array.isArray(consumed) || consumed.length !== 1) {
    sendJson(response, 400, { message: "This password reset code is invalid or expired." });
    return;
  }

  const salt = randomBytes(16);
  const passwordHash = await derivePassword(body.password, salt);
  const accountQuery = new URLSearchParams({
    email: `eq.${reset.email}`,
    select: "email"
  });
  const updated = await supabaseRequest(`accounts?${accountQuery}`, {
    method: "PATCH",
    body: {
      salt: salt.toString("hex"),
      password_hash: passwordHash.toString("hex")
    },
    prefer: "return=representation"
  });
  if (!Array.isArray(updated) || updated.length !== 1) {
    throw new HttpError(404, "Account could not be found while resetting the password.");
  }

  const remainingTokens = new URLSearchParams({ email: `eq.${reset.email}` });
  await supabaseRequest(`password_resets?${remainingTokens}`, {
    method: "DELETE",
    prefer: "return=minimal"
  });
  const sessionQuery = new URLSearchParams({
    matric: `eq."${account.matric.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
  });
  await supabaseRequest(`sessions?${sessionQuery}`, {
    method: "DELETE",
    prefer: "return=minimal"
  });

  sendJson(response, 200, { message: "Password reset successfully. You can now log in." });
}

async function getProfile(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to view your details." });
    return;
  }

  const results = await supabaseRequest(accountQueryByMatric(
    session.matric,
    "name,matric,email,sex,lga,state_of_origin,date_of_birth,first_name,last_name,job_title,timezone"
  ));
  const profile = Array.isArray(results) ? results[0] : null;
  if (!profile) {
    sendJson(response, 404, { message: "Account details could not be found." });
    return;
  }
  sendJson(response, 200, {
    name: profile.name || "",
    matric: profile.matric,
    email: profile.email || "",
    firstName: profile.first_name || "",
    lastName: profile.last_name || "",
    jobTitle: profile.job_title || "",
    timezone: profile.timezone || "",
    sex: profile.sex || "",
    lga: profile.lga || "",
    stateOfOrigin: profile.state_of_origin || "",
    dateOfBirth: profile.date_of_birth || ""
  });
}

async function saveUniversalProfile(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to save your profile." });
    return;
  }

  const body = await readJsonBody(request);
  const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
  const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
  const jobTitle = typeof body.jobTitle === "string" ? body.jobTitle.trim() : "";
  const timezone = typeof body.timezone === "string" ? body.timezone.trim() : "";
  if (!firstName || firstName.length > 100 || lastName.length > 100) {
    throw new HttpError(400, "Enter a valid first and last name.");
  }
  if (jobTitle.length > 120 || timezone.length > 64) {
    throw new HttpError(400, "Job title or timezone is too long.");
  }
  if (timezone) {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    } catch {
      throw new HttpError(400, "Select a valid timezone.");
    }
  }

  const name = [firstName, lastName].filter(Boolean).join(" ");
  const escapedMatric = session.matric.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const query = new URLSearchParams({
    matric: `eq."${escapedMatric}"`,
    select: "name,matric,email,first_name,last_name,job_title,timezone"
  });
  const updated = await supabaseRequest(`accounts?${query}`, {
    method: "PATCH",
    body: {
      name,
      first_name: firstName,
      last_name: lastName,
      job_title: jobTitle,
      timezone
    },
    prefer: "return=representation"
  });
  if (!Array.isArray(updated) || updated.length !== 1) {
    throw new HttpError(404, "Account details could not be saved.");
  }

  sendJson(response, 200, {
    message: "Profile updated successfully!",
    name: updated[0].name || name,
    matric: updated[0].matric,
    email: updated[0].email || "",
    firstName: updated[0].first_name || "",
    lastName: updated[0].last_name || "",
    jobTitle: updated[0].job_title || "",
    timezone: updated[0].timezone || ""
  });
}

async function logOut(request, response) {
  const sessionId = getSessionId(request);
  if (!/^[a-f0-9]{64}$/.test(sessionId)) {
    sendJson(response, 200, { message: "Logged out." }, {
      "Set-Cookie": clearSessionCookie()
    });
    return;
  }

  const sessionHash = createHash("sha256").update(sessionId).digest("hex");
  const query = new URLSearchParams({ session_hash: `eq.${sessionHash}` });
  try {
    await supabaseRequest(`sessions?${query}`, {
      method: "DELETE",
      prefer: "return=minimal"
    });
  } catch (error) {
    if (!(error instanceof HttpError) && !(error instanceof SupabaseError)) {
      throw error;
    }
    sendJson(response, 503, { message: "Your session could not be invalidated. Please try again." }, {
      "Set-Cookie": clearSessionCookie()
    });
    return;
  }

  sendJson(response, 200, { message: "Logged out." }, {
    "Set-Cookie": clearSessionCookie()
  });
}

async function exportAccountData(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to export your data." });
    return;
  }

  const results = await supabaseRequest(accountQueryByMatric(
    session.matric,
    "email,matric,name,sex,lga,state_of_origin,date_of_birth,created_at"
  ));
  const account = Array.isArray(results) ? results[0] : null;
  if (!account) {
    sendJson(response, 404, { message: "Account details could not be found." });
    return;
  }

  sendJson(response, 200, {
    exportedAt: new Date().toISOString(),
    account: {
      email: account.email,
      matric: account.matric,
      name: account.name,
      sex: account.sex || "",
      lga: account.lga || "",
      stateOfOrigin: account.state_of_origin || "",
      dateOfBirth: account.date_of_birth || "",
      createdAt: account.created_at
    }
  }, {
    "Content-Disposition": 'attachment; filename="account-data.json"'
  });
}

async function deleteAccount(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to delete your account." });
    return;
  }

  const escapedMatric = session.matric.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const accountQuery = new URLSearchParams({
    matric: `eq."${escapedMatric}"`,
    select: "matric"
  });
  const deletedAccounts = await supabaseRequest(`accounts?${accountQuery}`, {
    method: "DELETE",
    prefer: "return=representation"
  });
  if (!Array.isArray(deletedAccounts)) {
    throw new HttpError(502, "Account deletion could not be confirmed.");
  }

  const sessionQuery = new URLSearchParams({
    matric: `eq."${escapedMatric}"`
  });
  try {
    await supabaseRequest(`sessions?${sessionQuery}`, {
      method: "DELETE",
      prefer: "return=minimal"
    });
  } catch (error) {
    if (!(error instanceof HttpError) && !(error instanceof SupabaseError)) {
      throw error;
    }
    sendJson(response, 503, {
      message: "Account deletion completed, but active sessions could not be confirmed. Please contact support."
    }, {
      "Set-Cookie": clearSessionCookie()
    });
    return;
  }

  if (deletedAccounts.length !== 1) {
    sendJson(response, 404, { message: "Account details could not be found." }, {
      "Set-Cookie": clearSessionCookie()
    });
    return;
  }

  sendJson(response, 200, { message: "Account deleted." }, {
    "Set-Cookie": clearSessionCookie()
  });
}

async function saveProfile(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to save your details." });
    return;
  }

  const body = await readJsonBody(request);
  const profile = {
    name: body.name,
    sex: body.sex,
    lga: body.lga,
    state_of_origin: body.stateOfOrigin,
    date_of_birth: body.dateOfBirth
  };
  if (Object.values(profile).some((value) => typeof value !== "string")) {
    throw new HttpError(400, "Provide valid profile details.");
  }
  if (!profile.name.trim()) {
    throw new HttpError(400, "Name cannot be empty.");
  }
  if (!["", "Female", "Male", "Other", "Prefer not to say"].includes(profile.sex)) {
    throw new HttpError(400, "Select a valid sex option.");
  }
  if (!validDateOfBirth(profile.date_of_birth)) {
    throw new HttpError(400, "Enter a valid date of birth in YYYYMMDD format.");
  }

  const query = new URLSearchParams({
    matric: `eq."${session.matric.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`,
    select: "name,matric,sex,lga,state_of_origin,date_of_birth"
  });
  const updated = await supabaseRequest(`accounts?${query}`, {
    method: "PATCH",
    body: profile,
    prefer: "return=representation"
  });
  if (!Array.isArray(updated) || updated.length !== 1) {
    throw new HttpError(404, "Account details could not be saved.");
  }
  sendJson(response, 200, {
    message: "Your details have been saved.",
    name: updated[0].name,
    matric: updated[0].matric,
    sex: updated[0].sex || "",
    lga: updated[0].lga || "",
    stateOfOrigin: updated[0].state_of_origin || "",
    dateOfBirth: updated[0].date_of_birth || ""
  });
}

function passportObjectPath(matric) {
  const accountId = createHash("sha256").update(matric).digest("hex");
  return `${accountId}/passport`;
}

async function getPassportImage(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to view your passport picture." });
    return;
  }

  const result = await supabaseStorageRequest(passportObjectPath(session.matric), {
    method: "GET"
  });
  if (result.status === 404) {
    sendJson(response, 404, { message: "No passport picture uploaded." });
    return;
  }

  const contentType = result.headers.get("content-type") || "application/octet-stream";
  const image = Buffer.from(await result.arrayBuffer());
  response.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": image.length,
    "Cache-Control": "private, no-store",
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(image);
}

async function uploadPassportImage(request, response) {
  const session = await getCurrentSession(request);
  if (!session) {
    sendJson(response, 401, { message: "Please log in to upload a passport picture." });
    return;
  }

  const { file, contentType } = await readPassportImage(request);
  await supabaseStorageRequest(
    passportObjectPath(session.matric),
    { method: "PUT", body: file, contentType }
  );
  sendJson(response, 200, { message: "Passport picture uploaded." });
}

async function serveStatic(pathname, response) {
    const files = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/index.html": ["index.html", "text/html; charset=utf-8"],
    "/reset-password": ["index.html", "text/html; charset=utf-8"],
    "/family-message": ["family-message.html", "text/html; charset=utf-8"],
    "/style.css": ["style.css", "text/css"],
    "/app.js": ["app.js", "application/javascript"],
    "/manifest.json": ["manifest.json", "application/json"],
    "/sw.js": ["sw.js", "application/javascript"],
    "/download (3).jpg": ["download (3).jpg", "image/jpeg"]
  };
  const file = files[pathname];
  if (!file) {
    sendJson(response, 404, { message: "Not found." });
    return;
  }

  const contents = await readFile(path.join(__dirname, file[0]));
  response.writeHead(200, {
    "Content-Type": file[1],
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(contents);
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${HOST}:${PORT}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === "/auth/google" && request.method === "GET") {
      startGoogleSignIn(request, response);
      return;
    }
    if (googleCallbackPath && pathname === googleCallbackPath && request.method === "GET") {
      await finishGoogleSignIn(request, response, url);
      return;
    }
    if (pathname === "/api/signup" && request.method === "POST") {
      await signUp(request, response);
      return;
    }
    if (pathname === "/api/signup/check" && request.method === "POST") {
      await checkAccount(request, response);
      return;
    }
    if (pathname === "/api/login" && request.method === "POST") {
      await logIn(request, response);
      return;
    }
    if (pathname === "/api/logout" && request.method === "POST") {
      await logOut(request, response);
      return;
    }
    if (pathname === "/api/password-reset/request" && request.method === "POST") {
      await requestPasswordReset(request, response);
      return;
    }
    if (pathname === "/api/password-reset/confirm" && request.method === "POST") {
      await confirmPasswordReset(request, response);
      return;
    }
    if (pathname === "/api/profile" && request.method === "GET") {
      await getProfile(request, response);
      return;
    }
    if (pathname === "/api/profile" && request.method === "PATCH") {
      await saveProfile(request, response);
      return;
    }
    if (pathname === "/api/profile" && request.method === "POST") {
      await saveUniversalProfile(request, response);
      return;
    }
    if (pathname === "/api/profile/passport" && request.method === "GET") {
      await getPassportImage(request, response);
      return;
    }
    if (pathname === "/api/profile/passport" && request.method === "PUT") {
      await uploadPassportImage(request, response);
      return;
    }
    if (pathname === "/api/export-data" && request.method === "GET") {
      await exportAccountData(request, response);
      return;
    }
    if (pathname === "/api/delete-account" && request.method === "DELETE") {
      await deleteAccount(request, response);
      return;
    }
    if (pathname === "/api/me" && request.method === "GET") {
      const session = await getCurrentSession(request);
      if (!session) {
        sendJson(response, 401, { message: "Not logged in." });
        return;
      }
      sendJson(response, 200, {
        message: "Login successful.",
        matric: session.matric,
        name: session.name
      });
      return;
    }
    if (request.method === "GET") {
      await serveStatic(pathname, response);
      return;
    }
    sendJson(response, 405, { message: "Method not allowed." }, {
      Allow: "GET, POST, PATCH, PUT, DELETE"
    });
  } catch (error) {
    if (response.destroyed) {
      return;
    }
    if (error instanceof HttpError) {
      sendJson(response, error.status, { message: error.message });
      return;
    }
    if (error instanceof SupabaseError) {
      sendJson(response, 503, {
        message: supabaseErrorMessage(error)
      });
      return;
    }
    console.error("Request failed:", error);
    sendJson(response, 500, { message: "Server error. Please try again later." });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Login site running at http://${HOST}:${PORT}`);
});
