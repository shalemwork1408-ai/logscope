/**
 * Detection of vulnerability scanning: requests for files and admin pages
 * that automated scanners try on every site they find, such as /.env,
 * /.git/config, /wp-login.php or /phpmyadmin/, and path traversal attempts.
 *
 * A match only says that someone looked; it does not mean the request
 * succeeded. Check the status codes before worrying.
 */
const PATTERNS: RegExp[] = [
  // Dotfiles and version control metadata.
  /\/\.(env|git|svn|hg|aws|ssh|docker|npmrc|htpasswd|htaccess|ds_store)(\/|\.|$)/i,
  // WordPress, probed on every site whether or not it runs WordPress.
  /\/(wp-login\.php|xmlrpc\.php|wp-admin|wp-content|wp-includes|wp-config)/i,
  // Database and server admin panels.
  /\/(phpmyadmin|pma|myadmin|adminer)(\/|\.php|$)/i,
  /\/(server-status|server-info)$/i,
  /\/actuator(\/|$)/i,
  // CGI scripts and well-known exploit targets.
  /\/cgi-bin\//i,
  /\/vendor\/phpunit\//i,
  /\/(boaform|hnap1)(\/|$)/i,
  // Backups and database dumps.
  /\.(bak|old|orig|swp|sql|sqlite)$/i,
  // Path traversal, plain or percent-encoded.
  /(\.\.\/|\.\.\\|%2e%2e(%2f|\/|%5c))/i,
];

/** True when the path looks like a scanner probing for known weaknesses. */
export function isProbe(path: string): boolean {
  return PATTERNS.some((re) => re.test(path));
}
