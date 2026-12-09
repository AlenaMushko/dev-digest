import { describe, it, expect } from 'vitest';
import { parseComposeServices } from '../src/modules/onboarding/domain/compose.js';

describe('parseComposeServices inline depends_on', () => {
  it('reads an inline flow list with quotes and spaces, keeping valid names only', () => {
    const text = ['services:', '  web:', '    image: x', `    depends_on: [ api, "db" , 'a b', $bad ]`, '  api:', '    image: y'].join('\n');
    const web = parseComposeServices(text).find((s) => s.name === 'web');
    expect(web?.dependsOn).toEqual(['api', 'db']);
  });

  it('does not throw on an unclosed inline list', () => {
    const text = ['services:', '  web:', '    depends_on: [api, db', '    image: x'].join('\n');
    expect(() => parseComposeServices(text)).not.toThrow();
    expect(parseComposeServices(text)[0]?.name).toBe('web');
  });
});

describe('parseComposeServices', () => {
  it('parses image, build string, nested build context and depends_on list/map', () => {
    const text = [
      'services:',
      '  web:',
      '    image: "nginx:1"',
      '    build: ./web # comment',
      '    depends_on:',
      '      - api',
      '      - db',
      '  api:',
      '    build:',
      '      context: ./api',
      '      dockerfile: Dockerfile',
      '    depends_on:',
      '      db:',
      '        condition: service_healthy',
      '  db:',
      '    image: postgres:16',
      'volumes:',
      '  x:',
    ].join('\n');
    expect(parseComposeServices(text)).toEqual([
      { name: 'web', image: 'nginx:1', build: './web', dependsOn: ['api', 'db'] },
      { name: 'api', image: null, build: './api', dependsOn: ['db'] },
      { name: 'db', image: 'postgres:16', build: null, dependsOn: [] },
    ]);
  });

  it('ignores unsafe images, invalid service names and never throws', () => {
    const long = 'a'.repeat(81);
    const text = `services:\n  a:\n    image: \${IMG}\n  b:\n    image: ${long}\n  c:\n    image: *x\n  "bad name!":\n    image: x\n  d:\n    <<: *d\n    image: &i foo\n`;
    const res = parseComposeServices(text);
    expect(res.map((s) => s.name)).toEqual(['a', 'b', 'c', 'd']);
    expect(res.every((s) => s.image === null)).toBe(true);
    expect(parseComposeServices('')).toEqual([]);
    expect(parseComposeServices('\u0000{{{')).toEqual([]);
  });
});
