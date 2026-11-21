'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {imageMatches,formatMarkdown}=require('./draft-sync');

const crcTable=Uint32Array.from({length:256},(_,value)=>{
  for(let i=0;i<8;i++)value=value&1?0xedb88320^(value>>>1):value>>>1;
  return value;
});
function crc32(bytes){
  let value=0xffffffff;
  for(const byte of bytes)value=crcTable[(value^byte)&255]^(value>>>8);
  return (value^0xffffffff)>>>0;
}

// Store PNG/JPEG without recompressing, using the standard ZIP local and central records.
function zip(files){
  const records=[],index=[];
  let offset=0,indexSize=0;
  for(const [name,body] of files){
    const filename=Buffer.from(name);
    const checksum=crc32(body);
    const local=Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20,4);
    local.writeUInt16LE(0x800,6);
    local.writeUInt16LE(33,12); // 1980-01-01
    local.writeUInt32LE(checksum,14);
    local.writeUInt32LE(body.length,18);
    local.writeUInt32LE(body.length,22);
    local.writeUInt16LE(filename.length,26);
    records.push(local,filename,body);
    const central=Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20,4);
    central.writeUInt16LE(20,6);
    central.writeUInt16LE(0x800,8);
    central.writeUInt16LE(33,14);
    central.writeUInt32LE(checksum,16);
    central.writeUInt32LE(body.length,20);
    central.writeUInt32LE(body.length,24);
    central.writeUInt16LE(filename.length,28);
    central.writeUInt32LE(offset,42);
    index.push(central,filename);
    indexSize+=central.length+filename.length;
    offset+=local.length+filename.length+body.length;
  }
  const end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length,8);
  end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(indexSize,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...records,...index,end]);
}

async function markdownPackage(article,images){
  const files=new Map();
  const parts=[];
  let cursor=0;
  let size=0;
  const content=article.content;
  for(const image of imageMatches(content)){
    const name=/^\/media\/([a-f0-9]{32}\.(?:jpg|png))$/.exec(image.target)?.[1];
    if(!name)continue;
    if(!files.has(name)){
      const data=await fs.readFile(path.join(images,name)).catch(()=>{throw Error('找不到稿件图片：'+image.alt);});
      size+=data.length;
      if(size>48*1024*1024||files.size>=100)throw Error('稿件图片过多或超出打包大小上限');
      files.set(name,data);
    }
    parts.push(content.slice(cursor,image.index),'!['+image.alt+'](images/'+name+')');
    cursor=image.index+image.match.length;
  }
  if(!files.size)return {extension:'md',type:'text/markdown;charset=utf-8',bytes:Buffer.from(formatMarkdown(article))};
  const markdown=formatMarkdown({...article,content:parts.join('')+content.slice(cursor)});
  return {extension:'zip',type:'application/zip',bytes:zip([['article.md',Buffer.from(markdown)],...[...files].map(([name,data])=>['images/'+name,data])])};
}

module.exports={markdownPackage};
