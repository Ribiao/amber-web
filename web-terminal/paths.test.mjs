import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../tunnel/internal/desktop/ui/file-client.js', import.meta.url), 'utf8');
const {hostPath:path,projectFiles} = runInNewContext(source + '\n;({hostPath,projectFiles})');

test('remote paths are independent of the browser OS', () => {
    assert.equal(path.join('D:\\', '项目 1'), 'D:\\项目 1');
    assert.equal(path.leaf('D:\\'), 'D:');
    assert.equal(path.leaf('D:\\工程/工作区'), '工作区');
    assert.equal(path.join('/', 'Projects'), '/Projects');
    assert.equal(path.leaf('/'), '/');
    assert.equal(path.native('/var/work/a:b'), '/var/work/a:b');
    assert.equal(projectFiles.screenshots, '.amber/screenshots');
    assert.equal(projectFiles.join('D:/demo', projectFiles.screenshots), 'D:\\demo\\.amber\\screenshots');
    assert.equal(projectFiles.join('/demo', projectFiles.screenshots), '/demo/.amber/screenshots');
});

test('attachment results must be direct children of the selected directory', () => {
    assert.ok(path.inside('C:\\Temp', 'C:/Temp/ok.png'));
    for (const name of ['C:\\Temp-2\\a.png', 'C:/Temp/a/b.png', 'D:/Temp/a.png', 'C:/Temp/..', 'C:/Temp/']) {
        assert.ok(!path.inside('C:\\Temp', name));
    }
    assert.ok(path.inside('/', '/demo.txt'));
    assert.ok(!path.inside('/a', '/a/../x'));
});

test('pasted file paths quote PowerShell and POSIX arguments separately', () => {
    assert.equal(path.quote('C:/demo/a.png'), 'C:\\demo\\a.png');
    assert.equal(path.quote("D:\\O'Brien\\$a 1.png"), "'D:\\O''Brien\\$a 1.png'");
    assert.equal(path.quote("/tmp/O'Brien (1).png"), "'/tmp/O'\\''Brien (1).png'");
    for (const invalid of ['file.txt', 'C:relative', '\\\\server\\file', '/a\ncmd', 'C:\\a\rcmd', null]) {
        assert.throws(() => path.quote(invalid));
    }
});
