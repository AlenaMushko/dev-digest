import { SERVICE_NAME_RE } from '../constants.js';

const MAX_IMAGE = 80;
const MAX_SERVICES = 50;
const MAX_VALUE = 200;

export interface ComposeService {
  name: string;
  image: string | null;
  build: string | null;
  dependsOn: string[];
}

const lead = (raw: string): number => raw.length - raw.trimStart().length;

/** Value after `key:`, comment and surrounding quotes removed; '' when empty. */
function scalar(rest: string): string {
  let v = rest.replace(/\s+#.*$/, '').trim();
  const q = /^(["'])(.*)\1$/.exec(v);
  if (q) v = q[2]!;
  return v.length > MAX_VALUE ? '' : v;
}

/**
 * Line-based compose reader: only `image`, `build` (string or `context:`) and
 * `depends_on` (list or map) per service. Never throws; everything else ignored.
 */
export function parseComposeServices(text: string): ComposeService[] {
  const out: ComposeService[] = [];
  try {
    let inServices = false;
    let svcIndent = -1;
    let cur: ComposeService | null = null;
    let keyIndent = -1;
    let sub: 'build' | 'depends' | null = null;
    let subIndent = -1;

    for (const raw of text.split(/\r?\n/)) {
      if (/^\s*(#.*)?$/.test(raw)) continue;
      if (/^services\s*:/.test(raw)) {
        inServices = true;
        svcIndent = -1;
        cur = null;
        continue;
      }
      if (!inServices) continue;
      if (/^\S/.test(raw)) {
        inServices = false;
        cur = null;
        continue;
      }
      const ind = lead(raw);
      if (svcIndent === -1) svcIndent = ind;
      const line = raw.trim();

      if (ind === svcIndent) {
        cur = null;
        sub = null;
        const m = /^["']?([^\s:"']+)["']?\s*:/.exec(line);
        if (m && SERVICE_NAME_RE.test(m[1]!) && out.length < MAX_SERVICES) {
          cur = { name: m[1]!, image: null, build: null, dependsOn: [] };
          out.push(cur);
          keyIndent = -1;
        }
        continue;
      }
      if (!cur || ind < svcIndent) continue;
      if (keyIndent === -1) keyIndent = ind;

      if (ind === keyIndent) {
        sub = null;
        const m = /^([A-Za-z_][\w-]*)\s*:(.*)$/.exec(line);
        if (!m) continue;
        const val = scalar(m[2]!);
        if (m[1] === 'image') {
          if (val && val.length <= MAX_IMAGE && !/[$&*]|<</.test(val)) cur.image = val;
        } else if (m[1] === 'build') {
          if (val) cur.build = val;
          else {
            sub = 'build';
            subIndent = -1;
          }
        } else if (m[1] === 'depends_on') {
          const inline = /^\[(.*)\]$/.exec(val);
          if (inline) {
            for (const item of inline[1]!.split(',')) {
              const name = item.trim().replace(/^(["'])(.*)\1$/, '$2');
              if (SERVICE_NAME_RE.test(name) && !cur.dependsOn.includes(name)) cur.dependsOn.push(name);
            }
          } else if (!val) {
            sub = 'depends';
            subIndent = -1;
          }
        }
        continue;
      }

      // deeper than the service keys: belongs to build / depends_on
      if (sub === 'build') {
        const m = /^context\s*:(.*)$/.exec(line);
        const val = m ? scalar(m[1]!) : '';
        if (val && !cur.build) cur.build = val;
      } else if (sub === 'depends') {
        if (subIndent === -1) subIndent = ind;
        if (ind !== subIndent) continue;
        const l = /^-\s+(.+)$/.exec(line);
        const k = /^["']?([^\s:"']+)["']?\s*:/.exec(line);
        const name = l ? scalar(l[1]!) : k ? k[1]! : '';
        if (SERVICE_NAME_RE.test(name) && !cur.dependsOn.includes(name)) cur.dependsOn.push(name);
      }
    }
  } catch {
    return out;
  }
  return out;
}
