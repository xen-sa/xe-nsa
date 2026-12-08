// data.js — loads the two CSVs and turns them into a graph of concepts and quotes.
//
// Quotes tab   → source of truth: each quote, its reading, author, page, and the concepts it touches.
// Notes tab    → your own notes: note text, the concepts it touches, and optionally a quote it
//                responds to. Notes become nodes like quotes (marked note: true), so the path
//                can pass through them too.
// Concepts tab → the list of concepts (column "Concept"), plus an optional alias ("Concept2"),
//                e.g. Broken / Break. Quotes listed there that are missing from the Quotes tab
//                are added too, linked to that concept.

// Published Google Sheet (File → Share → Publish to web). Each tab is fetched as CSV.
// Edits in the sheet show up on reload (Google can take a few minutes to republish).
const SHEET = "https://docs.google.com/spreadsheets/d/e/2PACX-1vTTdZ0Ea04rJuiC_fkV7hEyMSMqi7F_hy_o-XVHEa2_CGoIMn2gftvW7I9xHL5BJsNYZH9hdTOzyc0K/pub";
const DATA_SOURCES = {
  concepts: [`${SHEET}?gid=397098925&single=true&output=csv`, " Concepts.csv"],
  quotes: [`${SHEET}?gid=0&single=true&output=csv`, " Quotes.csv"],
  notes: [`${SHEET}?gid=2119571965&single=true&output=csv`, " Notes.csv"],
};
// The local CSVs (file names start with a space) are only used if the sheet can't be reached.

// A quote's source line: "Author. Reading (p. 12)". Any missing part is left out.
function citeOf(q) {
  let cite = q.reading || "";
  if (q.author) cite = cite ? `${q.author}. ${cite}` : q.author;
  if (q.page) cite = cite ? `${cite} (p. ${q.page})` : `(p. ${q.page})`;
  return cite || "source unknown";
}

function parseCSV(text) {
  text = text.replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter(r => r.some(f => f.trim() !== ""));
}

const clean = s => (s || "").replace(/\s+/g, " ").trim();
// like clean, but keeps the line breaks typed in the sheet (e.g. dialogue)
const cleanKeepBreaks = s => (s || "")
  .replace(/\r\n?/g, "\n")
  .split("\n").map(l => l.replace(/[^\S\n]+/g, " ").trim()).join("\n")
  .replace(/\n{3,}/g, "\n\n")
  .trim();
const normKey = s => clean(s).toLowerCase();

async function loadGraph() {
  const fetchFirst = async sources => {
    let lastErr;
    for (const src of sources) {
      try {
        const res = await fetch(src.startsWith("http") ? src : encodeURI(src), { cache: "no-store" });
        if (!res.ok) throw new Error(`${src}: ${res.status}`);
        return await res.text();
      } catch (err) {
        console.warn("could not load", src, err);
        lastErr = err;
      }
    }
    throw lastErr;
  };
  const [conceptsText, quotesText, notesText] = await Promise.all([
    fetchFirst(DATA_SOURCES.concepts),
    fetchFirst(DATA_SOURCES.quotes),
    fetchFirst(DATA_SOURCES.notes).catch(() => ""), // notes are optional
  ]);
  return buildGraph(parseCSV(conceptsText), parseCSV(quotesText), notesText ? parseCSV(notesText) : []);
}

function buildGraph(conceptRows, quoteRows, noteRows = []) {
  const concepts = [];
  const byName = new Map(); // lowercased name or alias → concept

  const addConcept = names => {
    names = names.map(clean).filter(Boolean);
    const c = {
      id: concepts.length,
      kind: "concept",
      names,
      label: names[0],          // shown large
      sub: names[1] || "",      // optional second name, shown small underneath
      quotes: [],
    };
    concepts.push(c);
    names.forEach(n => byName.set(n.toLowerCase(), c));
    return c;
  };
  const conceptFor = name => byName.get(normKey(name)) || addConcept([name]);

  // --- concepts
  for (const row of conceptRows.slice(1)) {
    if (!clean(row[0])) continue;
    if (byName.has(normKey(row[0]))) continue;
    addConcept([row[0], row[1]]);
  }

  // --- quotes
  const quotes = [];
  const quoteByText = new Map();
  const link = (q, c) => {
    if (!q.concepts.includes(c)) { q.concepts.push(c); c.quotes.push(q); }
  };
  const addQuote = (text, reading, page, author) => {
    const q = {
      id: quotes.length,
      kind: "quote",
      text: cleanKeepBreaks(text),
      reading: clean(reading),
      page: clean(page),
      author: clean(author),
      concepts: [],
    };
    quotes.push(q);
    quoteByText.set(normKey(text), q);
    return q;
  };

  const header = quoteRows[0].map(normKey);
  const col = name => header.indexOf(name);
  const [iQ, iR, iP, iC, iA] = ["quote", "reading", "page", "concept", "author"].map(col);
  for (const row of quoteRows.slice(1)) {
    const text = row[iQ];
    if (!clean(text)) continue;
    const q = quoteByText.get(normKey(text)) || addQuote(text, row[iR], row[iP], iA >= 0 ? row[iA] : "");
    (row[iC] || "").split(",").map(clean).filter(Boolean)
      .forEach(name => link(q, conceptFor(name)));
  }

  // quotes that only appear in Concepts.csv
  for (const row of conceptRows.slice(1)) {
    const c = byName.get(normKey(row[0]));
    if (!c) continue;
    for (const cell of row.slice(2)) {
      const t = clean(cell);
      if (!t || t === "#N/A") continue;
      if (!quoteByText.has(normKey(t))) link(addQuote(t, "", ""), c);
    }
  }

  // --- notes: added after the quotes, as quote-like nodes
  if (noteRows.length) {
    const nh = noteRows[0].map(normKey);
    const [iN, iNC, iNQ] = ["note", "concept", "quote"].map(n => nh.indexOf(n));
    for (const row of noteRows.slice(1)) {
      const text = cleanKeepBreaks(row[iN]);
      if (!text) continue;
      const n = addQuote(text, "", "");
      n.note = true;
      n.refs = [];   // quotes this note responds to
      (row[iNC] || "").split(",").map(clean).filter(Boolean)
        .forEach(name => link(n, conceptFor(name)));
      const ref = iNQ >= 0 && clean(row[iNQ]);
      if (ref) {
        const q = quoteByText.get(normKey(ref)) ||
          quotes.find(x => !x.note && normKey(x.text).startsWith(normKey(ref)));
        if (q) { n.refs.push(q); (q.notes = q.notes || []).push(n); }
      }
    }
  }

  // --- concept ↔ concept edges, weighted by how many quotes they share
  const edgeMap = new Map();
  for (const q of quotes) {
    const cs = q.concepts;
    for (let i = 0; i < cs.length; i++)
      for (let j = i + 1; j < cs.length; j++) {
        const [a, b] = cs[i].id < cs[j].id ? [cs[i], cs[j]] : [cs[j], cs[i]];
        const k = a.id + "-" + b.id;
        if (!edgeMap.has(k)) edgeMap.set(k, { a, b, weight: 0, quotes: [] });
        const e = edgeMap.get(k);
        e.weight++;
        e.quotes.push(q);
      }
  }
  const edges = [...edgeMap.values()];
  for (const c of concepts) {
    c.neighbors = new Set();
    for (const e of edges) {
      if (e.a === c) c.neighbors.add(e.b);
      if (e.b === c) c.neighbors.add(e.a);
    }
  }

  const readings = [...new Set(quotes.map(q => q.reading || "Unknown source"))];
  return { concepts, quotes, edges, readings };
}
