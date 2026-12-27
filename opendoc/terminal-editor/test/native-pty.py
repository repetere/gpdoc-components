#!/usr/bin/env python3
"""Real POSIX PTY acceptance, including REST revision conflicts (synthetic server)."""
from contextlib import closing
import fcntl, json, os, pathlib, pty, re, select, struct, subprocess, tempfile, termios, time, urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
CLI=os.environ.get('OPENDOC_TEST_ENTRY',str(ROOT/'src/cli.mjs'))
FIXTURE=ROOT/'test/Review.md'
COLS,ROWS=104,37
class Terminal:
 def __init__(self,args,env,redirect_input=False):
  self.master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',ROWS,COLS,0,0))
  child_env={k:v for k,v in os.environ.items() if k not in ('NO_COLOR','NODE_DISABLE_COLORS','FORCE_COLOR','COLORTERM','CI','OPENDOC_TOKEN','TOKEN','TERM_PROGRAM')}
  child_env.update({'TERM':'xterm-256color','LC_ALL':'en_US.UTF-8',**env})
  self.proc=subprocess.Popen([CLI,*args],stdin=subprocess.DEVNULL if redirect_input else slave,stdout=slave,stderr=slave,env=child_env,close_fds=True)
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
 def quit(self):
  self.send(b'\x11')
  assert self.proc.wait(timeout=8)==0
 def close(self):
  try:
   if self.proc.poll() is None:
    self.proc.terminate()
    self.read(1) # Drain terminal restoration writes before waiting on macOS.
    self.proc.wait(timeout=5)
  finally:os.close(self.master)

# @spec OD-TERM-001, OD-TERM-002
def presentation(env):
 for mode in ('edit','split','preview'):
  with closing(Terminal(['open',str(FIXTURE),'--mode',mode],env)) as t:
   t.expect('OpenDoc '+mode)
   t.expect('B → C')
   if 'd = √(x² + y²)'.encode() not in t.data:t.expect('d = √(x² + y²)')
   raw=t.data.decode()
   text=re.sub(r'\x1b\[[0-9;?]*[a-zA-Z]','',raw)
   assert 'View checks ↗' in text and 'd = √(x² + y²)' in text and '│B: Review│' in text
   assert re.search(r'┌─+┬─+┬─+┐',text) and re.search(r'├─+┼─+┼─+┤',text)
   assert re.search(r'│Parse +│ +Core +│ +128│',text)
   colors=[]
   for style,word in [('1','Delivery report'),('4','View checks'),('1','const'),('0','"ready"'),('0','256')]:
    match=re.search(r'\x1b\[0;'+style+r';38;5;(\d+);48;5;\d+m'+word,raw)
    assert match, (mode,word)
    colors.append(match[1])
   assert colors[0]==colors[1] and len(set(colors))==4
   t.quit()
 with closing(Terminal(['view',str(FIXTURE)],{**env,'NO_COLOR':'1'})) as t:
  t.expect('OpenDoc preview Nano Pre read-only')
  t.expect('┼')
  assert not re.search(rb'\x1b\[[\d;]*(38|48);',t.data)
  t.quit()
 for locale in ('C','POSIX'):
  with closing(Terminal(['view',str(FIXTURE)],{**env,'LC_ALL':locale,'LANG':'en_US.UTF-8'})) as t:
   t.expect('A: Draft')
   assert b'38;5;' in t.data and b'+----' in t.data and '┼'.encode() not in t.data
   t.quit()

# @spec OD-TERM-004
def fallback(env):
 for command in ('view','open'):
  for flags,term,redirect in (([], 'dumb', False), (['--json'], 'xterm-256color', False), ([], 'xterm-256color', True)):
   with closing(Terminal([command,str(FIXTURE),*flags],{**env,'TERM':term},redirect_input=redirect)) as t:
    t.read(3)
    assert b'\x1b' not in t.data
    assert (t.proc.wait(timeout=3)==0)==(command=='view')
    if command=='view' and flags:assert json.loads(t.data)['markdown']==FIXTURE.read_text()
    elif command=='view':assert b'| Step | Owner | Pass |' in t.data
  master,slave=pty.openpty()
  try:
   r=subprocess.run([CLI,command,str(FIXTURE)],stdin=slave,capture_output=True,timeout=5,env={**os.environ,**env,'TERM':'xterm-256color'})
   assert b'\x1b' not in r.stdout+r.stderr
   assert (r.returncode==0)==(command=='view')
   if command=='view':assert b'| Step | Owner | Pass |' in r.stdout
  finally:os.close(master);os.close(slave)

# @spec OD-TERM-003
def remote_view(env,url,token,request):
 request('POST','/api/v1/documents',{'id':'report','title':'Report','content':FIXTURE.read_text()})
 base=['--url',url,'--allow-loopback-http']
 for menu in (False,True):
  args=['menu'] if menu else ['view','report']
  with closing(Terminal(base+args,env)) as t:
   t.expect('Access token (hidden): ')
   t.send(token.encode()+b'\r')
   if menu:
    t.expect('OpenDoc › ')
    t.send(b'v report\r')
   t.expect('OpenDoc preview Nano Pre read-only')
   t.expect('┼')
   t.send(b'\x1b[15~')
   t.expect('Reloaded')
   t.send(b'\x14X\x13')
   assert b'OpenDoc edit' not in t.data and b'OpenDoc split' not in t.data
   assert token.encode() not in t.data
   if menu:
    t.send(b'\x11')
    t.expect('OpenDoc › ')
    t.send(b'q\r')
    assert t.proc.wait(timeout=5)==0
   else:t.quit()
   doc,etag=request('GET','/api/v1/documents/report')
   assert doc['content']==FIXTURE.read_text() and etag=='"1"'

def run():
 with tempfile.TemporaryDirectory() as tmp:
  p=pathlib.Path(tmp)/'architecture.md';p.write_text('# Architecture\n\n**Shared Markdown engine** with native modes.\n\n| Layer | Status |\n| --- | --- |\n| CLI | Ready |\n| Store | Local or REST |\n\n> Revision-checked saves\n\n```js\nconst editor = "OpenDoc";\n```\n')
  env={'OPENDOC_STATE_DIR':str(pathlib.Path(tmp)/'drafts'),'OPENDOC_URL':'','OPENDOC_CONFIG':''}
  presentation(env)
  fallback(env)
  t=Terminal(['open',str(p)],env)
  try:
   t.expect('OpenDoc edit');t.send(b'\x14');t.expect('OpenDoc split');t.send(b'\x14');t.expect('OpenDoc preview');t.send(b'\x14');t.expect('OpenDoc edit');t.send(b'X');t.send(b'\x13');t.read(.7);assert p.read_text().startswith('X# Architecture');t.send(b'\x11');assert t.proc.wait(timeout=8)==0
  finally:t.close()
  # A fresh, authenticated synthetic reference service. Use only the temporary demo credential.
  demo=subprocess.Popen(['node',str(ROOT.parent/'src/demo.mjs')],env={**os.environ,'PORT':'0'},stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True)
  try:
   url=re.search(r'http://127\.0\.0\.1:\d+',demo.stdout.readline()).group();demo.stdout.readline();token=demo.stdout.readline().strip().rsplit(' ',1)[-1]
   def request(method,path,data=None,etag=None):
    headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'}
    if etag:headers['If-Match']=etag
    req=urllib.request.Request(url+path,json.dumps(data).encode() if data is not None else None,headers,method=method)
    with urllib.request.urlopen(req,timeout=5) as r:return json.load(r),r.headers.get('ETag')
   remote_view(env,url,token,request)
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
 print('Native ANSI, tables, media, fallbacks, read-only Preview, local and REST saves and stale conflict passed.')
if __name__=='__main__':run()
