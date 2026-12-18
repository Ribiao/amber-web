"""One-shot, loopback-only UI settings migration. No HC or file routes.

Both HTTP servers serve static pages. postMessage moves three allowlisted
preferences inside one browser tab. HTTP receives only an empty done POST.
"""
from contextlib import ExitStack
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from secrets import token_urlsafe
from threading import Event, Thread

SOURCE = """
const keys=['amber.layout','amber.tools','amber.replies'];
try {
  const items=keys.map(key=>localStorage.getItem(key));
  parent.postMessage({id:ID,items},DEST);
} catch {
  parent.postMessage({id:ID,error:true},DEST);
}
"""

TARGET = """
const label=document.querySelector('p'),button=document.querySelector('button');
const source=document.createElement('iframe');
source.hidden=true;
function finish(message){
  label.textContent=message;button.hidden=true;
  fetch(location.pathname+'/done',{method:'POST',body:''}).then(()=>{
    document.querySelector('a').hidden=false;
  });
}
window.addEventListener('message',event=>{
  if(event.source!==source.contentWindow||event.origin!==ORIGIN||event.data?.id!==ID)return;
  source.remove();
  const items=event.data.items,keys=['amber.layout','amber.tools','amber.replies'];
  if(!Array.isArray(items)||items.length!==keys.length)return finish('无法读取旧站点，原设置未变。');
  const saved=[];
  try {
    const entries=[];
    for(const [i,key] of keys.entries()){
      const item=items[i];
      if(!item||localStorage.getItem(key)!==null)continue;
      const value=JSON.parse(item);
      if(!value||typeof value!=='object'||Array.isArray(value)!==(key==='amber.replies'))continue;
      if(key==='amber.layout'&&(!value.prefs||!Array.isArray(value.groups)||!Array.isArray(value.open)))continue;
      entries.push([key,item]);
    }
    if(!entries.length)return finish('没有需要迁移的设置。新旧站点的数据均未更改。');
    label.textContent='可复制 '+entries.length+' 项设置。旧站点的数据会保留，已有的设置不会覆盖。';
    button.hidden=false;
    button.onclick=()=>{
      try {
        for(const [key,item] of entries){
          if(localStorage.getItem(key)!==null)continue;
          localStorage.setItem(key,item);saved.push(key);
        }
        finish('已复制 '+saved.length+' 项设置，请在 Amber Web 恢复后打开工作区。');
      } catch {
        for(const key of saved)localStorage.removeItem(key);
        finish('浏览器存储不可用，原设置未变。');
      }
    };
  } catch {finish('设置格式无法识别，原设置未变。')}
});
source.src=ORIGIN+location.pathname;
document.body.append(source);
"""

PAGE = """<!doctype html><html lang="zh-CN"><meta charset=utf-8>
<meta name=viewport content="width=device-width, initial-scale=1">
<title>Amber · 迁移本机设置</title>
<style>
:root{color-scheme:light dark;font:16px/1.65 system-ui}
body{margin:12vh auto;padding:24px;max-width:32em}
small{font-variant-numeric:tabular-nums;opacity:.7}h1{font-size:24px}p{min-height:4em}
button,a{font:inherit;border:0;border-radius:10px;padding:10px 18px;background:#ffc178;color:#37220c;text-decoration:none;cursor:pointer}
</style><body><small>Amber Web · FROM → TO</small><h1>迁移本机设置</h1>
<p>正在读取这个浏览器里的工作区、按键和快捷回复…</p>
<button hidden>复制设置</button><a hidden href="/">打开工作区</a>"""


def transfer(old_port, new_port, timeout=120, hostname="127.0.0.1"):
    if hostname not in ("localhost", "127.0.0.1") or old_port == new_port or not all(1024 <= p <= 65535 for p in (old_port, new_port)):
        raise ValueError("仅可在本机两个不同的非特权端口之间迁移")
    old, new = (f"http://{hostname}:{port}" for port in (old_port, new_port))
    nonce = token_urlsafe(24)
    route = "/move-" + nonce
    done = Event()

    class Transfer(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def authorized(self):
            return self.client_address[0] == "127.0.0.1" and self.headers.get("Host") == f"{hostname}:{self.server.server_port}"

        def do_POST(self):
            if not (self.authorized() and self.server.server_port == new_port and self.path == route + "/done"
                    and self.headers.get("Origin") == new and self.headers.get("Content-Length") == "0"):
                return self.send_error(403)
            self.send_response(204)
            self.end_headers()
            done.set()

        def do_GET(self):
            if not self.authorized() or self.path != route:
                return self.send_error(404)
            source = self.server.server_port == old_port
            if source:
                body, script, rule = "<!doctype html><body>", SOURCE, "frame-ancestors " + new
            else:
                body = PAGE.replace("FROM", str(old_port)).replace("TO", str(new_port))
                script, rule = TARGET, "frame-ancestors 'none'; connect-src 'self'; frame-src " + old
            script = f"const ID='{nonce}',ORIGIN='{old}',DEST='{new}';\n" + script
            content = (body + f'<script nonce="{nonce}">' + script + "</script>").encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", f"default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; base-uri 'none'; {rule}")
            self.send_header("Content-Length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

    with ExitStack() as stack:
        for port in (old_port, new_port):
            server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", port), Transfer))
            Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
            stack.callback(server.shutdown)
        print(new + route, flush=True)
        if not done.wait(timeout):
            raise TimeoutError("本机迁移已超时")


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("old", type=int)
    parser.add_argument("new", type=int)
    parser.add_argument("--hostname", default="127.0.0.1")
    options = parser.parse_args()
    transfer(options.old, options.new, hostname=options.hostname)
