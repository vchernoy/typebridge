import http.server, sys, urllib.parse
PAGE = """<!doctype html><meta charset=utf-8><title>keys</title><textarea id=t autofocus rows=4>MARK</textarea><script>
const mode=new URLSearchParams(location.search).get('mode'),b=new URLSearchParams(location.search).get('b');
const t=document.querySelector('#t');t.value='sel-'+b+'-'+mode;t.focus();t.select();
const log=x=>fetch('/log?'+encodeURIComponent(b+' '+mode+' '+x));
document.addEventListener('keydown',e=>{ if(['Meta','Shift','Control'].includes(e.key))return;
 const hit=(e.metaKey&&!e.ctrlKey&&!e.shiftKey&&e.code==='KeyE');
 if(hit&&mode==='prevent')e.preventDefault();
 log(`keydown key=${e.key} code=${e.code} meta=${e.metaKey} ctrl=${e.ctrlKey} shift=${e.shiftKey} prevented=${e.defaultPrevented} focus=${document.activeElement.id}`);});
window.addEventListener('blur',()=>log('window blur'));
log('ready focus='+document.hasFocus()+' ua='+navigator.userAgent+' platform='+navigator.platform);
</script>"""
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200); self.send_header('Content-Type','text/html'); self.end_headers()
        if self.path.startswith('/log?'):
            open('keys.log','a').write(urllib.parse.unquote(self.path[5:])+'\n')
        else: self.wfile.write(PAGE.encode())
    def log_message(self,*a): pass
http.server.ThreadingHTTPServer(('127.0.0.1',8123),H).serve_forever()
