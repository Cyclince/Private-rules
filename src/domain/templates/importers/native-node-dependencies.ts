import { parse as parseYaml } from 'yaml';
import type { BuiltinPolicyId } from '../../../shared/schemas/card';
import type { NativeIniImportFormat } from '../../../shared/template-import-formats';

export type NativeNodeDependencies = {
  builtinTags: Map<string, BuiltinPolicyId>;
  filters: Map<string, string>;
  nodes: Set<string>;
  providers: Set<string>;
};

/** Conservative guard against nested quantifiers and repeated ambiguous groups. It never executes the pattern. */
export function isSafeNativeNodeFilter(pattern: string): boolean {
  if (pattern.length > 512 || /[\r\n]/.test(pattern) || /\\[1-9]/.test(pattern)) return false;
  const groups: boolean[] = [];
  let inClass = false;
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === '\\') {
      index++;
      continue;
    }
    if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    if (inClass) continue;
    if (char === '(') {
      if (groups.length >= 16) return false;
      groups.push(false);
    } else if (char === ')') {
      if (groups.length === 0) return false;
      const risky = groups.pop();
      if (risky && /[+*{]/.test(pattern[index + 1] ?? '')) return false;
      if (risky && groups.length) groups[groups.length - 1] = true;
    } else if ('+*{|'.includes(char) && groups.length) groups[groups.length - 1] = true;
  }
  return groups.length === 0 && !inClass;
}

/** Only names and explicit filters are read. Node credentials and subscription addresses are never retained. */
export function readNativeNodeDependencies(text: string, format: NativeIniImportFormat): NativeNodeDependencies {
  const result: NativeNodeDependencies = {
    builtinTags: new Map(),
    filters: new Map(),
    nodes: new Set(),
    providers: new Set(),
  };
  if (format === 'sing-box-json') {
    try {
      const { outbounds } = JSON.parse(text);
      if (Array.isArray(outbounds)) {
        for (const item of outbounds) {
          if (!item || typeof item.tag !== 'string' || item.tag.length > 160) continue;
          if (item.type === 'direct') result.builtinTags.set(item.tag, 'DIRECT');
          else if (item.type === 'block') result.builtinTags.set(item.tag, 'REJECT');
          else if (typeof item.type === 'string' && !['selector', 'urltest'].includes(item.type))
            result.nodes.add(item.tag);
        }
      }
    } catch {
      /* The main parser reports malformed input. */
    }
    return result;
  }
  if (format === 'stash-yaml') {
    try {
      const profile = parseYaml(text, { maxAliasCount: 50, logLevel: 'error' });
      for (const name of Object.keys(profile?.['proxy-providers'] ?? {})) result.providers.add(name);
    } catch {
      /* The main parser reports malformed input. */
    }
    return result;
  }
  if (format !== 'loon-conf') return result;
  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*\[([^\]]+)\]/.exec(line);
    if (header) {
      section = header[1].trim().toLowerCase();
      continue;
    }
    if (section !== 'remote filter') continue;
    const filter = /^\s*([^=]+?)\s*=\s*NameRegex\s*,\s*FilterKey\s*=\s*"([^"\r\n]+)"\s*$/i.exec(line);
    if (!filter || filter[1].trim().length > 160 || !isSafeNativeNodeFilter(filter[2])) continue;
    if (result.filters.has(filter[1].trim())) result.filters.delete(filter[1].trim());
    else result.filters.set(filter[1].trim(), filter[2]);
  }
  return result;
}
