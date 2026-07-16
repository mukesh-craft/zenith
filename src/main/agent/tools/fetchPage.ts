import { BrowserWindow } from 'electron'
import type { AgentTool } from '../types'

const EXTRACT_SCRIPT = String.raw`(() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    if (!el) return '';
    const s = window.getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') return '';
    return clean(el.innerText || el.textContent || '');
  };
  const doc = document;
  const url = location.href;

  const title = clean(doc.title || '');
  const md = (n) => { const m = doc.querySelector(n); return m ? clean(m.getAttribute('content') || '') : '' };
  const description = md('meta[name="description"]') || md('meta[property="og:description"]') || md('meta[name="twitter:description"]');

  // ── Google Finance ──────────────────────────────────────────────
  if (/google\.com\/finance/i.test(url)) {
    const kvs = [];
    const allEls = doc.querySelectorAll('*');
    const labelMap = {
      'Open': 'Open', 'High': 'Day High', 'Low': 'Day Low',
      'Mkt. cap': 'Market Cap', 'Avg. vol': 'Avg Volume', 'Avg. vol.': 'Avg Volume',
      'P/E ratio': 'P/E (TTM)', '52-wk high': '52W High',
      '52-wk low': '52W Low', 'EPS': 'EPS (TTM)',
      'Volume': 'Volume', 'Beta': 'Beta',
      'Shares outstanding': 'Shares Outstanding',
      'Dividend yield': 'Dividend Yield',
      'Previous close': 'Previous Close', 'Day range': 'Day Range',
      'No. of employees': 'Employees',
      'Day change': 'Day Change', 'Change': 'Day Change',
      '% change': 'Day Change %', 'Change %': 'Day Change %',
      'Return': 'Day Change %',
      'Close': 'Close', 'Last': 'Last Price',
      'Price': 'Price', 'Current': 'Current Price',
      'Yield': 'Dividend Yield', 'Div yield': 'Dividend Yield',
      'P/E': 'P/E (TTM)', 'Price to earnings': 'P/E (TTM)',
    };
    for (const el of allEls) {
      if (el.children.length !== 0) continue;
      const text = clean(el.textContent || '');
      if (!labelMap[text]) continue;
      const parent = el.parentElement;
      if (!parent || parent.children.length !== 2) continue;
      const valueEl = parent.children[1];
      if (!valueEl) continue;
      const val = clean(valueEl.textContent || '');
      if (val && val !== text) {
        kvs.push(labelMap[text] + ' | ' + val);
      }
    }
    // Also try to extract from data-value attributes
    doc.querySelectorAll('[data-last-price]').forEach((el) => {
      const price = el.getAttribute('data-last-price');
      const change = el.getAttribute('data-change-percent') || el.getAttribute('data-change-absolute');
      if (price) kvs.push('Price | ' + price);
      if (change) kvs.push('Day Change | ' + change);
    });
    const seen = new Set();
    const uniq = kvs.filter(kv => { const k = kv.split('|')[0].trim(); if (seen.has(k)) return false; seen.add(k); return true; });
    return { title, description, text: visible(doc.body), tables: [], excerpt: description || visible(doc.body).slice(0, 500), kvPairs: uniq };
  }

  // ── CoinGecko ──────────────────────────────────────────────────
  if (/coingecko\.com/i.test(url)) {
    const kvs = [];
    const allEls = doc.querySelectorAll('*');
    const labelMap = {
      'Market Cap': 'Market Cap', 'Volume': 'Volume', 'Circulating Supply': 'Circulating Supply',
      'Total Supply': 'Total Supply', 'Max Supply': 'Max Supply', 'All-Time High': 'ATH',
      'All-Time Low': 'ATL', 'Fully Diluted Valuation': 'FDV', 'Price Change 24h': '24h Change',
      'Price Change 7d': '7d Change', 'Price Change 30d': '30d Change',
    };
    for (const el of allEls) {
      if (el.children.length !== 0) continue;
      const text = clean(el.textContent || '');
      if (!labelMap[text]) continue;
      const parent = el.parentElement;
      if (!parent || parent.children.length !== 2) continue;
      const valueEl = parent.children[1];
      if (!valueEl) continue;
      const val = clean(valueEl.textContent || '');
      if (val && val !== text) {
        kvs.push(labelMap[text] + ' | ' + val);
      }
    }
    // Also try dt/dd pairs
    doc.querySelectorAll('dt').forEach((dt) => {
      const dd = dt.nextElementSibling;
      if (!dd) return;
      const k = clean(dt.textContent || ''), v = clean(dd.textContent || '');
      if (k && v && k.length < 60 && v.length < 60) kvs.push(k + ' | ' + v);
    });
    const seen = new Set();
    const uniq = kvs.filter(kv => { const k = kv.split('|')[0].trim(); if (seen.has(k)) return false; seen.add(k); return true; });
    return { title, description, text: visible(doc.body), tables: [], excerpt: description || visible(doc.body).slice(0, 500), kvPairs: uniq };
  }

  // ── Yahoo Finance ───────────────────────────────────────────────
  if (/finance\.yahoo\.com/i.test(url)) {
    const kvs = [];
    const noise = new Set(['Trending tickers','Portfolio','Top gainers','Top losers','Most active','Top economic events','Earnings events','Cryptocurrency','Equity','ETF']);
    const sections = doc.querySelectorAll('section');
    sections.forEach(section => {
      const items = section.querySelectorAll('li, [data-testid="list-item"]');
      items.forEach(item => {
        const spans = item.querySelectorAll('span');
        if (spans.length >= 2) {
          const label = clean(spans[0].textContent || '');
          const value = clean(spans[1].textContent || '');
          if (label && value && label.length < 60 && value.length < 60 && !noise.has(label)) {
            kvs.push(label + ' | ' + value);
          }
        }
      });
    });
    const seen = new Set();
    const uniq = kvs.filter(kv => { const k = kv.split('|')[0].trim(); if (seen.has(k)) return false; seen.add(k); return true; });
    return { title, description, text: visible(doc.body), tables: [], excerpt: description || visible(doc.body).slice(0, 500), kvPairs: uniq };
  }

  // ── Generic fallback (any other site) ───────────────────────────
  doc.querySelectorAll('script,style,noscript,iframe,svg,link,meta').forEach((e) => e.remove());
  let text = visible(doc.body) || '';
  text = text.trim();

  const tables = Array.from(doc.querySelectorAll('table')).map((t) => {
    const rows = Array.from(t.querySelectorAll('tr')).map((r) =>
      Array.from(r.querySelectorAll('th,td')).map((c) => clean(c.innerText || c.textContent || '')).filter(Boolean)
    ).filter((r) => r.length);
    if (!rows.length) return '';
    const mx = Math.max(...rows.map((r) => r.length));
    const norm = rows.map((r) => { const o = r.slice(); while (o.length < mx) o.push(''); return o; });
    return [norm[0].join(' | '), norm[0].map(() => '---').join(' | '), ...norm.slice(1).map((r) => r.join(' | '))].join('\n');
  }).filter((t) => t && t.length > 2);

  const kvs = [];
  // dt/dd pairs
  doc.querySelectorAll('dt').forEach((dt) => {
    const dd = dt.nextElementSibling;
    if (!dd) return;
    const k = clean(dt.textContent || ''), v = clean(dd.textContent || '');
    if (k && v && k.length < 120 && v.length < 120) kvs.push(k + ' | ' + v);
  });
  // Generic label/value: leaf text nodes matching known financial labels
  const financeLabels = ['P/E','EPS','Market Cap','52W','High','Low','Volume','Open','Close','Dividend','Yield','Beta','Revenue','Profit','Margin','ROE','ROA','Debt','Equity','EBITDA'];
  const labelRe = new RegExp('^(' + financeLabels.join('|') + ')$', 'i');
  doc.querySelectorAll('*').forEach(el => {
    if (el.children.length !== 0) return;
    const text = clean(el.textContent || '');
    if (!labelRe.test(text)) return;
    const container = el.closest('div');
    if (!container || !container.parentElement) return;
    const siblings = container.parentElement.children;
    for (const sib of siblings) {
      if (sib !== container) {
        const val = clean(sib.textContent || '');
        if (val && val !== text && val.length < 80) {
          kvs.push(text + ' | ' + val);
          break;
        }
      }
    }
  });
  const seenK = new Set();
  const uniqKvs = kvs.filter(kv => { const k = kv.split('|')[0].trim().toLowerCase(); if (seenK.has(k)) return false; seenK.add(k); return true; });

  return { title, description, text, tables, excerpt: description || text.slice(0, 500), kvPairs: uniqKvs };
})();`

async function fetchViaChromium(url: string): Promise<any> {
  const w = new BrowserWindow({
    show: false,
    width: 1280,
    height: 900,
    webPreferences: {
      sandbox: false,
      nodeIntegration: false,
      contextIsolation: true
    }
  })
  w.webContents.on('did-start-navigation', (_e: any, u: any) => {
    if (!/^https?:/i.test(String(u))) w.webContents.stop()
  })

  try {
    await Promise.race([
      w.loadURL(url),
      new Promise((_, rej) => setTimeout(() => rej(new Error('Load timeout')), 15000))
    ])
    await new Promise(r => setTimeout(r, 6000))
    return await w.webContents.executeJavaScript(EXTRACT_SCRIPT)
  } finally {
    try { w.destroy() } catch {}
  }
}

export const fetchPageTool: AgentTool = {
  name: 'fetch_page',
  description: 'Fetch a page via real Chromium, extract text, tables, and financial key/value pairs (P/E, 52W, Market Cap, EPS, etc.).',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The URL to fetch' }
    },
    required: ['url']
  },
  execute: async (args) => {
    const url = (args.url as string) || ''
    if (!url) return JSON.stringify({ error: 'URL is required' })
    try {
      const d = await fetchViaChromium(url)
      const r: Record<string, unknown> = { url, title: d.title, text: d.text, excerpt: d.excerpt }
      if (d.description) r.description = d.description
      if (d.tables && d.tables.length) r.tables = d.tables
      if (d.kvPairs && d.kvPairs.length) r.kvPairs = d.kvPairs
      return JSON.stringify(r)
    } catch (e: any) {
      return JSON.stringify({ error: e.message || 'Failed to fetch page' })
    }
  },
}
