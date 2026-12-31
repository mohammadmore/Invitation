// Reads the rows of a guest list file in the browser: CSV/TSV text, or the first sheet of an .xlsx file.

import { parseRows } from '../shared/guests';

const MAX_BYTES = 10 * 1024 * 1024;

export async function readSheet(file: File): Promise<string[][]> {
  if (file.size > MAX_BYTES) throw new Error('حجم فایل بیش از ۱۰ مگابایت است.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw new Error('فایل XLS قدیمی پشتیبانی نمی‌شود؛ در اکسل آن را با فرمت XLSX یا CSV ذخیره کنید.');
  // Excel's "Unicode text" export is UTF-16.
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  return parseRows(new TextDecoder(utf16 ? 'utf-16le' : 'utf-8').decode(bytes));
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') throw new Error('این مرورگر فایل اکسل را نمی‌خواند؛ فهرست را کپی و در کادر جای‌گذاری کنید.');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Files of a zip archive, by name (read from its central directory). */
async function unzip(b: Uint8Array, wanted: (name: string) => boolean): Promise<Map<string, string>> {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let end = b.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('فایل اکسل خوانده نشد؛ ممکن است ناقص باشد.');
  const out = new Map<string, string>();
  let p = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    const method = v.getUint16(p + 10, true);
    const size = v.getUint32(p + 20, true);
    const nameLength = v.getUint16(p + 28, true);
    const name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nameLength));
    if (wanted(name)) {
      const at = v.getUint32(p + 42, true);
      const start = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true);
      const raw = b.subarray(start, start + size);
      out.set(name, new TextDecoder().decode(method === 8 ? await inflate(raw) : raw));
    }
    p += 46 + nameLength + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

const column = (ref: string) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

async function readXlsx(bytes: Uint8Array): Promise<string[][]> {
  const files = await unzip(bytes, n => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const sheet = [...files.keys()].filter(n => n.startsWith('xl/worksheets/')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
  if (!sheet) throw new Error('در این فایل برگه‌ای پیدا نشد.');
  const xml = (name: string) => new DOMParser().parseFromString(files.get(name) ?? '<x/>', 'application/xml');
  // Text of a cell, without the phonetic guides (rPh) some files carry
  const textOf = (el: Element) => [...el.getElementsByTagName('t')].filter(t => t.parentElement?.tagName !== 'rPh').map(t => t.textContent ?? '').join('');
  const strings = [...xml('xl/sharedStrings.xml').getElementsByTagName('si')].map(textOf);
  return [...xml(sheet).getElementsByTagName('row')].map(row => {
    const cells: string[] = [];
    [...row.getElementsByTagName('c')].forEach((c, i) => {
      const at = c.getAttribute('r') ? column(c.getAttribute('r')!) : i;
      const value = c.getElementsByTagName('v')[0]?.textContent ?? '';
      const type = c.getAttribute('t');
      const n = Number(value);
      // Phone numbers stored as numbers may be written as 9.123456789E9.
      cells[at] = type === 's' ? (strings[Number(value)] ?? '') : type === 'inlineStr' ? textOf(c) : type === 'str' || !value || !Number.isInteger(n) ? value : String(n);
    });
    return Array.from(cells, c => c ?? '');
  });
}
