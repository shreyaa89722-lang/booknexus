/**
 * Finds relative require() calls whose letter-case differs from the real file on disk.
 * Windows ignores case, Linux (Render, Railway, Vercel) does not, so these crash only after deploy.
 * Read-only. Run from the repo root:  node scripts/checkRequireCase.js [folder ...]
 */
const fs = require("fs");
const path = require("path");

const roots = process.argv.slice(2).length ? process.argv.slice(2) : ["backend", "tests"];
const SKIP = new Set(["node_modules", ".git", "dist", "test-results"]);

function walk(dir, out = []) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (SKIP.has(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, out);
        else if (/\.(js|cjs|mjs)$/.test(e.name)) out.push(p);
    }
    return out;
}

// True only if every segment of the path exists with EXACTLY this spelling.
function existsExact(abs) {
    const rel = path.relative(process.cwd(), abs);
    if (rel.startsWith("..")) return true; // outside the project: not checked
    let cur = process.cwd();
    for (const seg of rel.split(path.sep)) {
        if (!seg) continue;
        let names;
        try { names = fs.readdirSync(cur); } catch (e) { return false; }
        if (!names.includes(seg)) return false;
        cur = path.join(cur, seg);
    }
    return true;
}

const candidates = (base) => [base, base + ".js", base + ".cjs", base + ".json", path.join(base, "index.js")];
const re = /require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g;

let problems = 0;
let files = 0;
for (const root of roots) {
    if (!fs.existsSync(root)) { console.log(`(skipping missing folder: ${root})`); continue; }
    for (const file of walk(root)) {
        files++;
        const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
        lines.forEach((line, i) => {
            let m;
            re.lastIndex = 0;
            while ((m = re.exec(line))) {
                const base = path.resolve(path.dirname(file), m[1]);
                if (candidates(base).some(existsExact)) continue;
                const looseHit = candidates(base).some((c) => fs.existsSync(c) && fs.statSync(c).isFile());
                problems++;
                console.log(`${looseHit ? "CASE MISMATCH" : "MISSING OR WRONG CASE"}  ${file}:${i + 1}  require("${m[1]}")`);
            }
        });
    }
}
console.log(`\nChecked ${files} files. Problems: ${problems}`);
process.exit(problems ? 1 : 0);
