// rsr-eo-bridge — tiny HTTPS↔FTPS relay for RSR DirectConnect EO ordering.
//
// n8n's FTP node can't speak FTPS (TLS), so this service is the only thing
// between the n8n order workflows and RSR's FTP server. It is deliberately
// dumb: upload one file, list a directory, download one file. All order
// intelligence lives in Supabase + n8n.
//
// Config (environment variables, all secrets stay here):
//   RSR_EO_HOST    FTP host            (default ftps.rsrgroup.com)
//   RSR_EO_PORT    control port        (default 21)
//   RSR_EO_SECURE  "true" = explicit FTPS, "implicit" = implicit FTPS,
//                  "false" = plain FTP  (default true)
//   RSR_EO_USER    RSR account number / FTP user
//   RSR_EO_PASS    FTP password
//   RSR_EO_DIR_IN  where EORD files go      (default "eo/incoming")
//   RSR_EO_DIR_OUT where responses appear   (default "eo/outgoing")
//   BRIDGE_KEY     shared secret; callers must send x-bridge-key
//   PORT           http listen port (Render sets this)

import express from "express";
import { Client } from "basic-ftp";
import { Readable, Writable } from "stream";

const {
  RSR_EO_HOST = "ftps.rsrgroup.com",
  RSR_EO_PORT = "21",
  RSR_EO_SECURE = "true",
  RSR_EO_USER = "",
  RSR_EO_PASS = "",
  RSR_EO_DIR_IN = "eo/incoming",
  RSR_EO_DIR_OUT = "eo/outgoing",
  BRIDGE_KEY = "",
  PORT = 3000,
} = process.env;

const app = express();
app.use(express.json({ limit: "2mb" }));

const SAFE_NAME = /^[A-Za-z0-9._-]{1,120}$/;

function auth(req, res, next) {
  if (BRIDGE_KEY && req.get("x-bridge-key") === BRIDGE_KEY) return next();
  res.status(401).json({ error: "missing or wrong x-bridge-key" });
}

async function withClient(fn) {
  const client = new Client(30000);
  try {
    await client.access({
      host: RSR_EO_HOST,
      port: Number(RSR_EO_PORT),
      user: RSR_EO_USER,
      password: RSR_EO_PASS,
      secure: RSR_EO_SECURE === "implicit" ? "implicit" : RSR_EO_SECURE === "true",
      secureOptions: { rejectUnauthorized: false },
    });
    return await fn(client);
  } finally {
    client.close();
  }
}

// health (used as a cold-start warmup target; no auth, reveals nothing)
app.get("/", (_req, res) => res.send("rsr-eo-bridge running"));

// one-time setup helper: show the directory layout the login actually sees,
// so RSR_EO_DIR_IN/OUT can be corrected without redeploying code
app.get("/eo/probe", auth, async (_req, res) => {
  try {
    const out = await withClient(async (c) => {
      const root = await c.list("/");
      const dirs = {};
      for (const d of root.filter((f) => f.isDirectory).slice(0, 10)) {
        try {
          dirs[d.name] = (await c.list("/" + d.name)).map((f) => f.name).slice(0, 20);
        } catch (e) {
          dirs[d.name] = "unreadable: " + String(e).slice(0, 80);
        }
      }
      return { root: root.map((f) => f.name), dirs };
    });
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get("/eo/list", auth, async (_req, res) => {
  try {
    const files = await withClient((c) => c.list(RSR_EO_DIR_OUT));
    res.json({
      files: files
        .filter((f) => !f.isDirectory)
        .map((f) => ({ name: f.name, size: f.size })),
    });
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get("/eo/download", auth, async (req, res) => {
  const name = String(req.query.file || "");
  if (!SAFE_NAME.test(name)) return res.status(400).json({ error: "bad filename" });
  try {
    const content = await withClient(async (c) => {
      const chunks = [];
      const sink = new Writable({
        write(chunk, _enc, cb) { chunks.push(chunk); cb(); },
      });
      await c.downloadTo(sink, RSR_EO_DIR_OUT + "/" + name);
      return Buffer.concat(chunks).toString("utf8");
    });
    res.json({ filename: name, content });
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.post("/eo/upload", auth, async (req, res) => {
  const { filename, content } = req.body || {};
  if (typeof filename !== "string" || !SAFE_NAME.test(filename))
    return res.status(400).json({ error: "bad filename" });
  if (typeof content !== "string" || content.length === 0)
    return res.status(400).json({ error: "content required" });
  try {
    await withClient((c) =>
      c.uploadFrom(Readable.from([Buffer.from(content, "ascii")]), RSR_EO_DIR_IN + "/" + filename)
    );
    res.json({ ok: true, filename, bytes: content.length });
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.listen(Number(PORT), () => console.log(`rsr-eo-bridge listening on :${PORT}`));
