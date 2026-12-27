#!/usr/bin/env python3
"""Real POSIX PTY acceptance, including REST revision conflicts (synthetic server)."""
import fcntl, json, os, pathlib, pty, re, select, struct, subprocess, tempfile, termios, time, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
CLI=os.environ.get('OPENDOC_TEST_ENTRY',str(ROOT/'src/cli.mjs'))
CAPTURE=os.environ.get('OPENDOC_CAPTURE_DIR')
COLS,ROWS=110,27
class Terminal:
 def __init__(self,args,env):
  self.master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',ROWS,COLS,0,0))
  self.proc=subprocess.Popen(['node',CLI,*args],stdin=slave,stdout=slave,stderr=slave,env={**os.environ,**env,'TERM':'xterm-256color'},close_fds=True)
  os.close(slave);self.data=bytearray();self.pos=0
 def read(self,seconds=.25):
  deadline=time.monotonic()+seconds
  while time.monotonic()<deadline:
   if not select.select([self.master],[],[],max(0,deadline-time.monotonic()))[0]:break
   try:b=os.read(self.master,65536)
   except OSError:break
   if not b:break
   self.data.extend(b)
 def expect(self,word,timeout=8):
  target=word.encode();deadline=time.monotonic()+timeout
  while time.monotonic()<deadline:
   self.read(.2);found=self.data.find(target,self.pos)
   if found>=0:self.pos=found+len(target);return
   if self.proc.poll() is not None:break
  raise AssertionError('missing terminal frame '+word+' (exit='+str(self.proc.poll())+')')
 def send(self,text):os.write(self.master,text);self.read(.15)
 def capture(self,label):
  if not CAPTURE:return
  self.read(.7)
  import pyte
  from PIL import Image, ImageDraw, ImageFont
  screen=pyte.Screen(COLS,ROWS);stream=pyte.Stream(screen);stream.feed(self.data.decode('utf-8','replace'))
  # Render the actual terminal emulator cells; this is not a design mockup.
  font=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf',14)
  bold=ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf',14)
  cw,ch=9,20;img=Image.new('RGB',(COLS*cw+28,ROWS*ch+28),'#18212b');d=ImageDraw.Draw(img)
  palette={'default':'#e5e7eb','black':'#000000','white':'#e5e7eb','red':'#f87171','blue':'#60a5fa','green':'#86efac','cyan':'#67e8f9','magenta':'#d8b4fe','yellow':'#fcd34d','brown':'#b45309','brightblack':'#9ca3af','brightwhite':'#ffffff'}
  def color(c,bg=False):return '#18212b' if c=='default' and bg else palette.get(c,'#'+c if re.fullmatch('[0-9a-fA-F]{6}',c or '') else '#18212b' if bg else '#e5e7eb')
  for y in range(ROWS):
   for x in range(COLS):
    cell=screen.buffer[y][x];fg,bg=color(cell.fg),color(cell.bg,True)
    if cell.reverse:fg,bg=bg,fg
    d.rectangle((14+x*cw,14+y*ch,14+(x+1)*cw-1,14+(y+1)*ch-1),fill=bg)
    d.text((14+x*cw,14+y*ch),cell.data,fill=fg,font=bold if cell.bold else font)
  img.save(pathlib.Path(CAPTURE)/(label+'.png'))
 def close(self):
  if self.proc.poll() is None:self.proc.terminate();self.proc.wait(timeout=5)
  os.close(self.master)

def run():
 with tempfile.TemporaryDirectory() as tmp:
  p=pathlib.Path(tmp)/'architecture.md';p.write_text('# Architecture\n\n**Shared Markdown engine** with native modes.\n\n| Layer | Status |\n| --- | --- |\n| CLI | Ready |\n| Store | Local or REST |\n\n> Revision-checked saves\n\n```js\nconst editor = "OpenDoc";\n```\n')
  env={'OPENDOC_STATE_DIR':str(pathlib.Path(tmp)/'drafts'),'OPENDOC_URL':'','OPENDOC_CONFIG':''}
  t=Terminal(['open',str(p)],env)
  try:
   t.expect('OpenDoc edit');t.capture('opendoc-native-edit');t.send(b'\x14');t.expect('OpenDoc split');t.capture('opendoc-native-split');t.send(b'\x14');t.expect('OpenDoc preview');t.capture('opendoc-native-preview');t.send(b'\x14');t.expect('OpenDoc edit');t.send(b'X');t.send(b'\x13');t.read(.7);assert p.read_text().startswith('X# Architecture');t.send(b'\x11');assert t.proc.wait(timeout=8)==0
  finally:t.close()
  # A fresh, authenticated synthetic reference service. The token never leaves child env.
  demo=subprocess.Popen(['node',str(ROOT.parent/'src/demo.mjs')],env={**os.environ,'PORT':'0'},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  try:
   url=re.search(r'http://127\.0\.0\.1:\d+',demo.stdout.readline()).group();demo.stdout.readline();token=demo.stdout.readline().strip().rsplit(' ',1)[-1]
   def request(method,path,data=None,etag=None):
    headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'}
    if etag:headers['If-Match']=etag
    req=urllib.request.Request(url+path,json.dumps(data).encode() if data is not None else None,headers,method=method)
    with urllib.request.urlopen(req,timeout=5) as r:return json.load(r),r.headers.get('ETag')
   request('POST','/api/v1/documents',{'id':'demo','title':'Demo','content':'# Remote\n'})
   t=Terminal(['--url',url,'--allow-loopback-http','open','demo'],{**env,'OPENDOC_TOKEN':token})
   try:
    t.expect('OpenDoc edit');t.send(b'X');t.send(b'\x13');t.read(.8);saved,etag=request('GET','/api/v1/documents/demo');assert saved['content']=='X# Remote\n'
    request('PUT','/api/v1/documents/demo',{'title':'Demo','content':'# Concurrent\n'},etag)
    t.send(b'Y');t.send(b'\x13');t.read(.8);current,_=request('GET','/api/v1/documents/demo');assert current['content']=='# Concurrent\n'
    files=list((pathlib.Path(tmp)/'drafts').glob('draft-*/draft.md'));assert files and any('Y' in f.read_text() for f in files)
    assert token.encode() not in t.data
   finally:t.close()
  finally:demo.terminate();demo.wait(timeout=5)
 print('Native PTY edit/split/preview, local save, REST save and stale conflict passed.')
if __name__=='__main__':run()
