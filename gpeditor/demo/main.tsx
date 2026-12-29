import katex from 'katex';
import 'katex/dist/katex.min.css';
import React, { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GpdocEditor, type GpdocEditorRef } from '../dist/index.js';
import '../dist/editor.css';
import './demo.css';
Object.assign(window, { katex });
const sample = '# A technical workspace\n\nEdit this document like a rich document, and keep the Markdown source.\n\n## Project notes\n\n- [x] Review the specification\n- [ ] Write the implementation\n\n| Component | Status |\n| --- | --- |\n| Editor | Ready |\n| Source | Portable |\n\n```js\nconst result = items.map(item => item.name);\n```\n\n![Synthetic geometric illustration](/demo/illustration.svg)\n\n**Bold** and *italic* are editable formatting, not raw markers.\n';
function Demo(){
 const [value,setValue]=useState(sample);const [mode,setMode]=useState<'rich'|'source'|'preview'>('rich');const [theme,setTheme]=useState<'light'|'dark'>('light');const ref=useRef<GpdocEditorRef>(null);
 return <main className={theme}><header><h1>OpenDoc · Rich Markdown</h1><div className="buttons"><button aria-pressed={mode==='rich'} onClick={()=>setMode('rich')}>Editor</button><button aria-pressed={mode==='source'} onClick={()=>setMode('source')}>Source</button><button aria-pressed={mode==='preview'} onClick={()=>setMode('preview')}>Preview</button><button onClick={()=>setTheme(theme==='light'?'dark':'light')}>{theme==='light'?'Dark':'Light'}</button><button onClick={()=>{const b=new Blob([value],{type:'text/markdown'});const u=URL.createObjectURL(b),a=document.createElement('a');a.href=u;a.download='notes.md';a.click();setTimeout(()=>URL.revokeObjectURL(u),0)}}>Download Markdown</button></div></header><section aria-label="Markdown document">{mode==='source'?<textarea aria-label="Markdown source" value={value} onChange={e=>setValue(e.target.value)}/>:<GpdocEditor key={mode} ref={ref} value={value} onChange={setValue} theme={theme} editable={mode==='rich'} fitContentToWindow gutterVisible imageEditMode="modal" designTheme={{tokens:{colors:{accent:'#3559ae'}}}}/>}</section><footer>Local demo · No account, backend, or automatic save</footer></main>
}
createRoot(document.getElementById('root')!).render(<Demo/>);
