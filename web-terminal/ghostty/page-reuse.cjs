// Run out of process so a stalled WASM write cannot hang the test runner.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {Ghostty} = require('../../tunnel/internal/desktop/ui/ghostty-web.js');
const wasm = process.argv[2] || path.join(__dirname, '../../tunnel/internal/desktop/ui/ghostty-vt.wasm');
const program = new WebAssembly.Module(fs.readFileSync(wasm));
const rich = ('\x1b]8;;https://example.org/guide\x1b\\' + 'Alpha'.repeat(8) +
    '\x1b]8;;\x1b\\e\u0301\r\n').repeat(125);
const plain = 'Hello world\r\n'.repeat(180);
for (const [cols,rows] of [[63,62],[55,55],[52,60],[130,43]]) {
    const engine = new Ghostty(new WebAssembly.Instance(program, {env:{log(){}}}));
    const vt = engine.createTerminal(cols,rows,{scrollbackLimit:5000});
    try {
        for (let i=0;i<12;i++) {
            // Grow the hyperlink storage, then scroll those pages out.
            vt.write(rich);
            vt.write(plain);
            vt.update();
            const grid = vt.getViewport();
            for (let row=0;row<rows;row++) {
                const cells = grid.slice(row*cols,(row+1)*cols);
                const line = cells.map(c=>String.fromCodePoint(c.codepoint||32)).join('').trimEnd();
                assert.equal(line,row===rows-1?'':'Hello world',cols+'x'+rows+' pass '+i+' row '+row);
                assert.ok(cells.every(c=>!c.hyperlink_id && !c.grapheme_len));
            }
        }
    } finally {
        vt.free();
    }
}
