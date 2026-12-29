// Startup file for cPanel "Setup Node.js App" / Phusion Passenger. No settings are needed:
// everything below is only a default and can be overridden by environment variables or .env.
// (Written in old JavaScript on purpose, so that an outdated Node.js can still show its message.)
var http = require('http');
var os = require('os');
var path = require('path');

function page(title, text) {
  return '<!doctype html><html lang="fa" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>' + title + '</title>' +
    '<body style="font:16px/2 Tahoma,sans-serif;max-width:560px;margin:12vh auto;padding:0 20px;color:#111"><h1 style="font-size:22px">' + title + '</h1><p>' + text + '</p>' +
    '<p>بعد از اصلاح، در صفحه Setup Node.js App دکمه Restart را بزنید و این صفحه را دوباره باز کنید.</p></body></html>';
}

/** The app can't run: say why, instead of the host's generic error page. */
function failed(err) {
  console.error('[fatal]', err);
  var code = err && err.code;
  var text = 'علت در آخرین خط‌های فایل stderr.log داخل پوشه برنامه نوشته شده است. آن را برای پشتیبانی بفرستید.';
  if (code === 'OLD_NODE') text = 'نسخه Node.js این برنامه روی هاست ' + process.versions.node + ' است. در Setup Node.js App نسخه 22 یا 20 را انتخاب کنید.';
  else if (code === 'MODULE_NOT_FOUND' || /index\.html not found/.test(String(err && err.message))) text = 'بعضی فایل‌های برنامه پیدا نشد. فایل zip را دوباره آپلود و Extract کنید؛ پوشه‌های dist و dist-server باید کنار app.js باشند.';
  else if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') text = 'برنامه اجازه نوشتن در پوشه اطلاعات (expo-invite-data) را ندارد. دسترسی (Permissions) این پوشه را در File Manager روی 755 بگذارید.';
  else if (code === 'ENOSPC' || code === 'EDQUOT') text = 'فضای هاست پر شده است. فایل‌های اضافه را پاک کنید یا فضای هاست را بیشتر کنید.';
  http.createServer(function (_req, res) {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(page('برنامه هنوز اجرا نشده است', text));
  }).listen(process.env.PORT || 3000);
  // Then start afresh with the next visit, in case the cause was temporary.
  setTimeout(function () { process.exit(1); }, 60000);
}
global.startupFailed = failed;

var home = os.homedir();
// In the home folder, never next to an app that was put inside a public web folder.
var base = home && home !== '/' && (__dirname + path.sep).indexOf(home + path.sep) === 0 ? home : path.join(__dirname, '..');
process.env.NODE_ENV = process.env.NODE_ENV || 'production';
process.env.DEFAULT_DATA_DIR = path.join(base, 'expo-invite-data');
process.env.DEFAULT_PUBLIC_URL = '__PUBLIC_URL__';
process.env.APP_VERSION = '__VERSION__';

if (parseInt(process.versions.node, 10) < 18) {
  var old = new Error('Node.js ' + process.versions.node + ' is too old');
  old.code = 'OLD_NODE';
  failed(old);
} else {
  try {
    require('./dist-server/server.cjs');
  } catch (err) {
    failed(err);
  }
}
