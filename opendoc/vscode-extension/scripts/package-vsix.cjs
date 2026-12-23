// Original MIT, deterministic local-only unsigned VSIX packager.
// Uses Node standard library, no external packaging or signing utility.
'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),manifest=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&apos;');
const prop=(id,value)=>`<Property Id="${esc(id)}" Value="${esc(value)}"/>`;
const xml=`<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
<Metadata>
<Identity Language="en-US" Id="${esc(manifest.name)}" Version="${esc(manifest.version)}" Publisher="${esc(manifest.publisher)}"/>
<DisplayName>${esc(manifest.displayName)}</DisplayName>
<Description xml:space="preserve">${esc(manifest.description)}</Description>
<Tags></Tags><Categories>${esc(manifest.categories.join(','))}</Categories><GalleryFlags>Public</GalleryFlags>
<Properties>
${prop('Microsoft.VisualStudio.Code.Engine',manifest.engines.vscode)}
${prop('Microsoft.VisualStudio.Code.ExtensionDependencies','')}
${prop('Microsoft.VisualStudio.Code.ExtensionPack','')}
${prop('Microsoft.VisualStudio.Code.ExtensionKind',manifest.extensionKind.join(','))}
${prop('Microsoft.VisualStudio.Code.ExecutesCode','true')}
${prop('Microsoft.VisualStudio.Services.Links.Source',manifest.repository.url)}
${prop('Microsoft.VisualStudio.Services.GitHubFlavoredMarkdown','true')}
</Properties><License>extension/LICENSE.txt</License>
</Metadata>
<Installation><InstallationTarget Id="Microsoft.VisualStudio.Code"/></Installation><Dependencies/>
<Assets>
<Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/readme.md" Addressable="true"/>
<Asset Type="Microsoft.VisualStudio.Services.Content.License" Path="extension/LICENSE.txt" Addressable="true"/>
</Assets></PackageManifest>
`;
const types='<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="cjs" ContentType="application/javascript"/><Default Extension="json" ContentType="application/json"/><Default Extension="md" ContentType="text/markdown"/><Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="txt" ContentType="text/plain"/><Default Extension="vsixmanifest" ContentType="text/xml"/></Types>';
const files=new Map([
 ['[Content_Types].xml',Buffer.from(types)],['extension.vsixmanifest',Buffer.from(xml)],
 ...[['LICENSE','extension/LICENSE.txt'],['README.md','extension/readme.md'],['package.json','extension/package.json'],['assets/opendoc.svg','extension/assets/opendoc.svg'],['src/client.cjs','extension/src/client.cjs'],['src/extension.cjs','extension/src/extension.cjs'],['src/workspace.cjs','extension/src/workspace.cjs']].map(([source,destination])=>[destination,fs.readFileSync(path.join(root,source))])
]);
const crcTable=Uint32Array.from({length:256},(_,value)=>{for(let i=0;i<8;i++)value=(value&1)?(0xedb88320^(value>>>1)):value>>>1;return value>>>0;});
function crc32(bytes){let crc=0xffffffff;for(const byte of bytes)crc=(crcTable[(crc^byte)&0xff]^(crc>>>8))>>>0;return (crc^0xffffffff)>>>0;}
// ZIP STORE method, fixed DOS time, UTF-8 names, explicit allowlist. No hidden
// files, signing materials, build dependencies, credentials, or source tests.
const locals=[],central=[];let offset=0,centralLength=0;
for(const [name,data] of files){
 const bytes=Buffer.from(name),checksum=crc32(data);
 const l=Buffer.alloc(30);l.writeUInt32LE(0x04034b50,0);l.writeUInt16LE(20,4);l.writeUInt16LE(0x0800,6);l.writeUInt16LE(33,12);l.writeUInt32LE(checksum,14);l.writeUInt32LE(data.length,18);l.writeUInt32LE(data.length,22);l.writeUInt16LE(bytes.length,26);
 const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x0800,8);c.writeUInt16LE(33,14);c.writeUInt32LE(checksum,16);c.writeUInt32LE(data.length,20);c.writeUInt32LE(data.length,24);c.writeUInt16LE(bytes.length,28);c.writeUInt32LE(offset,42);
 locals.push(l,bytes,data);central.push(c,bytes);offset+=l.length+bytes.length+data.length;centralLength+=c.length+bytes.length;
}
const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.size,8);end.writeUInt16LE(files.size,10);end.writeUInt32LE(centralLength,12);end.writeUInt32LE(offset,16);
const dist=path.join(root,'dist');fs.mkdirSync(dist,{recursive:true});
const name=`${manifest.name}-${manifest.version}.vsix`;fs.writeFileSync(path.join(dist,name),Buffer.concat([...locals,...central,end]));
console.log('Built unsigned local VSIX: '+name);
