import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLibrary, groupSeries, isImage, normalizeSmb, progressFor, splitSeriesAndVolume, spreadIndices } from '../public/core.js';
const files = paths => paths.map(path => ({path,getFile:async()=>new Blob()}));
test('用户给定的两部漫画保持独立，章节与页码按数字排序', () => {
  const library=buildLibrary(files(['网球王子/10/10.jpg','网球王子/2/10.jpg','网球王子/2/2.jpg','网球王子/1/1.jpg','网球王子新/102/1.jpg','网球王子新/101/1.jpg']), '漫画库','root');
  assert.equal(library.length,2);
  const book=library.find(b=>b.title==='网球王子');
  assert.deepEqual(book.chapters.map(c=>c.path),['1','2','10']);
  assert.deepEqual(book.chapters[1].pages.map(p=>p.name),['2.jpg','10.jpg']);
  assert.deepEqual(library.find(b=>b.title==='网球王子新').chapters.map(c=>c.path),['101','102']);
});
test('直接选择单本漫画目录与任意深度子目录',()=>{
  let [book]=buildLibrary(files(['2/1.jpg','1/2.jpg','1/1.jpg']), '网球王子','root');
  assert.equal(book.title,'网球王子');assert.equal(book.chapters.length,2);assert.equal(book.pageCount,3);
  [book]=buildLibrary(files(['作品/第一卷/1/1.jpg','作品/第一卷/2/1.jpg']), '书库','root');
  assert.deepEqual(book.chapters.map(c=>c.path),['第一卷/1','第一卷/2']);
});
test('隐藏文件与非图片过滤，根目录图片可按单本读取',()=>{
  const [book]=buildLibrary(files(['2.jpg','10.jpg','1.JPG','.secret/a.jpg','__notes.txt','Thumbs.db']), '选集','root');
  assert.deepEqual(book.chapters[0].pages.map(p=>p.name),['1.JPG','2.jpg','10.jpg']);
  assert.equal(isImage('a.svg'),false);assert.equal(isImage('a.AVIF'),true);
});
test('可手动纠正目录识别，强制多本时根目录图片不会丢失',()=>{
  const books=buildLibrary(files(['第一话/1.jpg','第二话/1.jpg']), '漫画','r','single');
  assert.equal(books.length,1);assert.equal(books[0].chapters.length,2);
  const multiple=buildLibrary(files(['1.jpg','第二本/1/1.jpg']), '书库','r','multiple');
  assert.equal(multiple.length,2);assert.equal(multiple.find(b=>b.title==='书库').chapters[0].pages[0].name,'1.jpg');
});
test('双页封面独立、奇偶页与最终单页不会越界',()=>{
  assert.deepEqual(spreadIndices(0,6,true),[0]);assert.deepEqual(spreadIndices(2,6,true),[1,2]);
  assert.deepEqual(spreadIndices(5,6,true),[5]);assert.deepEqual(spreadIndices(4,5,false),[4]);
  assert.deepEqual(spreadIndices(-1,2,false),[0,1]);assert.deepEqual(spreadIndices(0,0),[]);
});
test('SMB 正规化保留分享目录并拒绝凭据与其他协议',()=>{
  assert.equal(normalizeSmb('192.168.1.10/Comics/'),'smb://192.168.1.10/Comics');
  assert.equal(normalizeSmb('\\\\nas\\Comics'),'smb://nas/Comics');
  for(const bad of ['smb://user:pass@nas/Comics','https://nas/Comics','smb://nas','smb://nas/Comics?secret=x','javascript:alert(1)'])assert.throws(()=>normalizeSmb(bad));
});
test('阅读进度跨章节累计',()=>{
  const [book]=buildLibrary(files(['1/1.jpg','1/2.jpg','2/1.jpg','2/2.jpg']), '漫画','r');
  assert.equal(progressFor(book,1,0),75);assert.equal(progressFor(book,1,1),100);
});
test('大型多本书库（25本/2500页）能快速整理并保持章节顺序',()=>{
  const paths=[];
  for(let b=1;b<=25;b++)for(let c=1;c<=10;c++)for(let p=1;p<=10;p++)paths.push(`漫画${b}/第${c}话/${p}.jpg`);
  const t0=performance.now();
  const lib=buildLibrary(files(paths),'SMB总目录','root');
  assert.equal(lib.length,25);
  assert.equal(lib[0].chapters.length,10);
  assert.equal(lib[0].pageCount,100);
  assert.equal(lib[1].title,'漫画2');
  assert.equal(lib[0].chapters[1].title,'第2话');
  assert.ok(performance.now()-t0<1500);
});
test('首页按漫画名合并同漫画下所有分册到二级目录，且不误合并不同漫画',()=>{
  assert.deepEqual(splitSeriesAndVolume('海贼王 第01卷'), { seriesTitle:'海贼王', volumeLabel:'第01卷', explicit:true });
  assert.deepEqual(splitSeriesAndVolume('灌篮高手 Vol.02'), { seriesTitle:'灌篮高手', volumeLabel:'Vol.02', explicit:true });
  assert.deepEqual(splitSeriesAndVolume('进击的巨人 [10]'), { seriesTitle:'进击的巨人', volumeLabel:'10', explicit:true });
  const books=[
    ...buildLibrary(files([
      '海贼王 第01卷/1.jpg','海贼王 第01卷/2.jpg',
      '海贼王 第02卷/1.jpg','海贼王 第10卷/1.jpg',
      '灌篮高手 01/1.jpg','灌篮高手 02/1.jpg',
      'Mob Psycho 100/1.jpg',
      '网球王子/1/1.jpg','网球王子新/1/1.jpg',
    ]), '总书库', 'src1', 'multiple'),
    ...buildLibrary(files(['1.jpg','2.jpg']), '海贼王 第03卷', 'src2', 'single'),
  ];
  const series=groupSeries(books);
  assert.equal(series.length, 5);
  const op=series.find(s=>s.title==='海贼王');
  assert.equal(op.books.length, 4);
  assert.deepEqual(op.items.map(i=>i.title), ['第01卷','第02卷','第03卷','第10卷']);
  assert.equal(op.pageCount, 6);
  const sd=series.find(s=>s.title==='灌篮高手');
  assert.deepEqual(sd.items.map(i=>i.title), ['01','02']);
  assert.ok(series.some(s=>s.title==='Mob Psycho 100'));
  assert.ok(series.some(s=>s.title==='网球王子'));
  assert.ok(series.some(s=>s.title==='网球王子新'));
});
test('同一漫画目录下混有“漫画名_(1..10)”与纯“Vol.11”时合并为同一本书并按卷号排序',()=>{
  const entries=[];
  for(let i=1;i<=10;i++)entries.push(`為什麼老師會在這裡!_(${i})/1.jpg`);
  entries.push('Vol.11/1.jpg');
  const root='[为什么老师会在这里！？][蘇募ロウ][Vol.01-Vol.11][尖端][电子版]';
  const autoBooks=buildLibrary(files(entries), root, 'src', 'auto');
  assert.equal(autoBooks.length, 1);
  assert.equal(autoBooks[0].title, '為什麼老師會在這裡!');
  assert.equal(autoBooks[0].chapters.length, 11);
  assert.deepEqual(autoBooks[0].chapters.map(c=>c.title), ['第 1 册','第 2 册','第 3 册','第 4 册','第 5 册','第 6 册','第 7 册','第 8 册','第 9 册','第 10 册','Vol.11']);
  const multiBooks=buildLibrary(files(entries), root, 'src', 'multiple');
  const merged=groupSeries(multiBooks);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].title, '為什麼老師會在這裡!');
  assert.deepEqual(merged[0].items.map(i=>i.title), ['1','2','3','4','5','6','7','8','9','10','Vol.11']);
});
test('魔法少女小圆等“上/中/下”及带出版社后缀的分册合并为一本书并按上→中→下排序',()=>{
  const root='[ハノカゲ][魔法少女小圆～The different story～][3完][东立][电子版]';
  // 1. 纯 上/中/下
  const bare=buildLibrary(files(['下/1.jpg','上/1.jpg','中/1.jpg']), root, 's1', 'auto');
  assert.equal(bare.length, 1);
  assert.deepEqual(bare[0].chapters.map(c=>c.title), ['上','中','下']);
  // 2. 漫画名 + 上/中/下(完)
  const named=buildLibrary(files([
    '魔法少女小圆～The different story～下(完)/1.jpg',
    '魔法少女小圆～The different story～上/1.jpg',
    '魔法少女小圆～The different story～中/1.jpg',
  ]), root, 's2', 'auto');
  assert.equal(named.length, 1);
  assert.equal(named[0].title, '魔法少女小圆～The different story～');
  assert.deepEqual(named[0].chapters.map(c=>c.title), ['上','中','下(完)']);
  // 3. 带共同前后缀标签，如 [ハノカゲ][魔法少女小圆][上][东立]
  const tagged=buildLibrary(files([
    '[ハノカゲ][魔法少女小圆][下][东立]/1.jpg',
    '[ハノカゲ][魔法少女小圆][上][东立]/1.jpg',
    '[ハノカゲ][魔法少女小圆][中][东立]/1.jpg',
  ]), root, 's3', 'auto');
  assert.equal(tagged.length, 1);
  assert.deepEqual(tagged[0].chapters.map(c=>c.title), ['上','中','下']);
  // 4. 无分隔符直接拼接 上/中/下
  const tight=buildLibrary(files(['魔法少女小圆下/1.jpg','魔法少女小圆上/1.jpg','魔法少女小圆中/1.jpg']), root, 's4', 'auto');
  assert.equal(tight.length, 1);
  assert.deepEqual(tight[0].chapters.map(c=>c.title), ['上','中','下']);
});
