import sonarjs from 'eslint-plugin-sonarjs';
import tseslint from 'typescript-eslint';
const ids = ["no-hardcoded-ip","code-eval","no-hardcoded-passwords","pseudo-random","file-permissions","no-os-command-from-path","production-debug","os-command","hashing","no-unsafe-unzip","cors","disabled-auto-escaping","no-clear-text-protocols","publicly-writable-directories","no-intrusive-permissions","x-powered-by","hidden-files","content-length","disabled-resource-integrity","no-mixed-content","no-mime-sniff","no-referrer-policy","strict-transport-security","confidential-information-logging","slow-regex","no-hardcoded-secrets","sql-queries","web-sql-database","cookie-no-httponly","csrf","xml-parser-xxe","weak-ssl","no-weak-keys","no-weak-cipher","encryption-secure-mode","insecure-jwt-token","unverified-certificate","unverified-hostname","file-uploads","link-with-target-blank","no-ip-forward","stateful-regex"];
export default [
  { ignores: ['**/node_modules/**','dist/**','coverage/**','docs-site/.vitepress/dist/**','docs/**','reports/**'] },
  { files: ['**/*.{ts,mts,cts,js,mjs,cjs}'], languageOptions: { parser: tseslint.parser }, plugins: { sonarjs },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    rules: Object.fromEntries(ids.map(i => ['sonarjs/'+i, 'warn'])) },
];
