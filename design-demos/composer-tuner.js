/* composer-tuner · prototype logic. Local only: no persistence, no production wiring. */
const SCHEMA='dsh-prompt-optimizer.composer-design.v1';
const defaults={layout:'inline',theme:'dark',roleMode:'all',visibleRoles:3,actionDensity:'full',buttonSize:32,chipHeight:28,spacing:12,radius:26,fontSize:16,composerWidth:100,showMetrics:false,
  proactiveRecommend:true,recDelay:400,recPlacement:'float',recLimit:3,recThreshold:50,ghostComplete:true,ghostDelay:0};
const state={...defaults};
/* transient UI state: lives in the preview only, never exported */
const ui={activeRole:1,listening:false,modeIdx:0,dismissed:new Set(),recSig:'',recScores:new Map(),ghost:null,pkOpen:false,pkIdx:0,log:[],undo:null};
const presets={compact:{buttonSize:28,chipHeight:24,spacing:6,radius:12,fontSize:15},standard:{buttonSize:32,chipHeight:28,spacing:12,radius:26,fontSize:16},roomy:{buttonSize:38,chipHeight:34,spacing:14,radius:24,fontSize:17}};
const presetNames={compact:'紧凑',standard:'标准',roomy:'宽松'};
/* role catalogue: kw drives the simulated recommendation engine */
const ROLES=[
  {name:'嵌入式静态分析与合规工程师',desc:'MISRA / CERT 扫描、编译告警归零',kw:['固件','misra','静态分析','合规','告警','cert','嵌入式','mcu']},
  {name:'Git 工作流专家',desc:'分支策略、rebase、提交规范',kw:['git','分支','rebase','提交','commit','合并','merge','cherry']},
  {name:'开源合规审查员',desc:'许可证兼容、SBOM、依赖审计',kw:['license','许可','开源','sbom','依赖','gpl','mit','apache']},
  {name:'README 技术写作',desc:'安装章节、配置说明、FAQ',kw:['readme','安装','文档','配置','faq','示例','章节','npm install','常见问题']},
  {name:'前端性能工程师',desc:'首屏、bundle 体积、懒加载',kw:['性能','首屏','bundle','lcp','懒加载','打包','vite']},
  {name:'安全渗透测试',desc:'鉴权、注入、依赖漏洞',kw:['安全','注入','xss','鉴权','漏洞','渗透','csrf']},
  {name:'CI/CD 流水线工程师',desc:'GitHub Actions、缓存、制品',kw:['ci','流水线','action','部署','发布','构建','缓存']},
  {name:'数据库迁移专家',desc:'schema 变更、回滚脚本',kw:['迁移','sql','schema','表结构','索引','回滚','数据库']},
];
const roleNames=ROLES.map(r=>r.name);
/* inline completions: [tail trigger, continuation inserted by Tab] */
const GHOSTS=[
  ['安装章节','：先执行 npm install，再按 .env.example 配置环境变量，最后附一张运行成功的截图'],
  ['常见问题','：至少覆盖 Node 版本不符、pnpm 安装失败、端口占用三类，每条给出命令行解法'],
  ['截图示例','：统一用 scripts/capture.sh 生成，避免手工截图尺寸与主题不一致'],
  ['pnpm run check','，确保 lint、typecheck 与测试全部通过后再提交'],
];
const layoutNames={inline:'并列工具轨',shelf:'角色推荐架',focus:'焦点工作台'};
const themeNames={light:'浅色',dark:'深色',paper:'暖灰'};
const modeNames={all:'多枚标签',current:'当前 + 数量',scroll:'横向滚动'};
const densityNames={compact:'精简',full:'完整'};
const placementNames={float:'浮层',inline:'内嵌'};
const $=id=>document.getElementById(id);
const icons={plus:'<path d="M8 3v10M3 8h10"/>',check:'<path d="m3 8.2 3.1 3.1L13 4.5"/>',tray:'<path d="M2.5 3.5h11v8h-3l-1.3 1.5H6.8L5.5 11.5h-3z"/><path d="M2.5 8.5h3l1 1h3l1-1h3"/>',help:'<circle cx="8" cy="8" r="6"/><path d="M6.2 6.1a1.9 1.9 0 1 1 3.2 1.4c-.9.8-1.4 1.1-1.4 2.1M8 11.9v.1"/>',sliders:'<path d="M3 4h10M3 8h10M3 12h10"/><path d="M6 2.7v2.6M10 6.7v2.6M7 10.7v2.6"/>',atom:'<ellipse cx="8" cy="8" rx="6.2" ry="2.7"/><ellipse cx="8" cy="8" rx="6.2" ry="2.7" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.2" ry="2.7" transform="rotate(120 8 8)"/><circle cx="8" cy="8" r=".8" fill="currentColor" stroke="none"/>',database:'<ellipse cx="8" cy="3.5" rx="5" ry="2"/><path d="M3 3.5v9c0 1.1 2.2 2 5 2s5-.9 5-2v-9M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',mic:'<rect x="6" y="2" width="4" height="8" rx="2"/><path d="M4 7.5a4 4 0 0 0 8 0M8 11.5V14M5.5 14h5"/>',arrow:'<path d="M8.3 1c.4.1.7.2 1 .45.25.17.5.42.74.67l4.67 4.7-1.4 1.4L9 3.95V15H7V3.95L2.7 8.25 1.3 6.85 6 2.1c.25-.24.49-.49.72-.65C7 .2 7.3.04 7.7 0 7.9-.03 8.1-.02 8.3 0Z" fill="currentColor" stroke="none"/>',chevron:'<path d="m4 6 4 4 4-4"/>',stop:'<rect x="4" y="4" width="8" height="8" rx="3" fill="currentColor"/>'};
function icon(name){return '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">'+icons[name]+'</svg>'}
const composer=$('composer'),input=$('input'),msgs=$('msgs');
function matchPreset(){return Object.keys(presets).find(k=>Object.entries(presets[k]).every(([a,v])=>state[a]===v))||''}

/* ---------- undo: every plugin-side write to the draft or the active role is reversible ---------- */
let toastTimer=0;
function toast(message,{undo,error}={}){
  const t=$('toast');clearTimeout(toastTimer);
  t.classList.toggle('error',Boolean(error));
  t.innerHTML=esc(message)+(undo?'<button class="toast-undo" id="toastUndo">撤销</button>':'');
  t.classList.add('show');
  toastTimer=setTimeout(()=>{t.classList.remove('show');ui.undo=null},error?2600:6000);
  if(undo){ui.undo=undo;$('toastUndo').addEventListener('click',()=>{const fn=ui.undo;ui.undo=null;t.classList.remove('show');fn()})}
}
function snapshot(){return {role:ui.activeRole,text:getInputText(),attachments:$('attachments').innerHTML}}
function restore(s){ui.activeRole=s.role;setInputText(s.text);$('attachments').innerHTML=s.attachments;renderRoles();runRecommend();logEvent('undo','已撤销上一步')}

/* ---------- draft helpers (the inline ghost is not part of the draft) ---------- */
function stripGhost(){input.querySelectorAll('.ghost-inline').forEach(g=>g.remove())}
function getInputText(){const c=input.cloneNode(true);c.querySelectorAll('.ghost-inline').forEach(g=>g.remove());return c.textContent}
function setInputText(text){stripGhost();input.textContent=text;updateSend();scheduleRecommend()}
function caretToEnd(){const sel=getSelection();sel.selectAllChildren(input);sel.collapseToEnd()}
function insertText(text){
  stripGhost();input.focus();input.textContent+=text;caretToEnd();
  updateSend();runRecommend();
}

/* ---------- roles ---------- */
function roleMarkup(){
  const n=roleNames.length;
  const chip=(i,extra,attrs)=>'<button type="button" class="role'+(i===ui.activeRole?' active':'')+(extra||'')+'" data-i="'+i+'" aria-pressed="'+(i===ui.activeRole)+'" title="点击切换选中"'+(attrs||'')+'>'+roleNames[i]+'</button>';
  if(state.roleMode==='current')return chip(ui.activeRole)+'<button type="button" class="role more" data-open-picker aria-label="查看全部角色">+'+(n-1)+'</button>';
  const N=Number(state.visibleRoles);
  const idxs=state.roleMode==='scroll'?roleNames.map((_,i)=>i):[...Array(Math.min(N,n)).keys()];
  if(state.roleMode==='all'&&ui.activeRole>=N)idxs[idxs.length-1]=ui.activeRole;
  return idxs.map(i=>chip(i)).join('')
    +(state.roleMode==='all'&&N<n?'<button type="button" class="role more" data-open-picker aria-label="查看全部角色">+'+(n-N)+'</button>':'');
}
function renderRoles(){
  const html=roleMarkup();
  const inline=$('inlineRoles'),shelf=$('shelfRoles');
  inline.innerHTML=html;shelf.innerHTML=html;
  inline.classList.toggle('scrolling',state.roleMode==='scroll');
  shelf.classList.toggle('scrolling',state.roleMode==='scroll');
  $('focusRoles').innerHTML=roleNames.map((_,i)=>'<button type="button" class="role'+(i===ui.activeRole?' active':'')+'" data-i="'+i+'" aria-pressed="'+(i===ui.activeRole)+'">'+roleNames[i]+'</button>').join('');
}

/* ---------- actions row ---------- */
function renderActions(){
  const set=state.actionDensity==='full'?[['check','检查'],['tray','收纳'],['help','帮助'],['sliders','参数'],['atom','智能工具'],['database','数据']]:[['check','检查'],['tray','收纳'],['help','帮助']];
  $('actions').innerHTML=set.map(([v,label])=>'<button class="btn" aria-label="'+label+'" title="'+label+'">'+icon(v)+'</button>').join('')
    +'<button class="btn db-more" aria-label="更多数据选项" title="更多数据选项">'+icon('chevron')+'</button>'
    +(state.actionDensity==='full'?'<button class="btn voice" id="voiceBtn" aria-label="语音听写" title="语音听写">'+icon('mic')+'</button>':'')
    +'<button class="btn send" id="sendBtn" aria-label="发送" title="发送（Enter）">'+icon('arrow')+'</button>';
  if(!$('voiceBtn'))ui.listening=false;
  composer.classList.toggle('listening',ui.listening);
  if(ui.listening)$('voiceBtn').classList.add('active');
  bindActions();
}
function bindActions(){
  document.querySelectorAll('#actions .btn:not(.send)').forEach(b=>b.addEventListener('click',()=>{
    if(b.classList.contains('voice')){
      ui.listening=!ui.listening;
      composer.classList.toggle('listening',ui.listening);
      b.classList.toggle('active',ui.listening);
    }else{pulse(b)}
  }));
  $('sendBtn').addEventListener('click',()=>{if($('sendBtn').classList.contains('ready'))sendMessage()});
}

/* ---------- live composer behaviour ---------- */
input.addEventListener('input',()=>{stripGhost();updateSend();scheduleRecommend()});
input.addEventListener('keydown',e=>{
  if(e.key==='Enter'&&!e.shiftKey){
    e.preventDefault();
    if($('sendBtn')&&$('sendBtn').classList.contains('ready'))sendMessage();
    return;
  }
  if(e.key==='Tab'&&ui.ghost&&state.ghostComplete){
    e.preventDefault();
    acceptGhost();
  }
});
function acceptGhost(){
  const g=input.querySelector('.ghost-inline');if(!g)return;
  const {trigger,text}=ui.ghost;
  g.replaceWith(document.createTextNode(text));caretToEnd();
  ui.ghost=null;updateSend();runRecommend();
  logEvent('acceptGhost','Tab 采纳补全「'+trigger+'…」');
}
function updateSend(){
  const has=getInputText().trim().length>0||$('attachments').children.length>0;
  const send=$('sendBtn');if(!send)return;
  send.classList.toggle('ready',has&&!send.classList.contains('busy')&&!send.classList.contains('done'));
}
function sendMessage(){
  const send=$('sendBtn');
  const text=getInputText().trim();
  const files=[...$('attachments').children].map(c=>c.dataset.name).join('、');
  const content=text+(files?(text?'  ':'')+'📎 '+files:'');
  if(!content)return;
  send.classList.remove('ready');send.classList.add('busy');
  setTimeout(()=>{
    send.classList.remove('busy');send.classList.add('done');send.innerHTML=icon('check');
    const b=document.createElement('div');b.className='bubble';b.textContent=content;
    msgs.appendChild(b);msgs.scrollTop=msgs.scrollHeight;
    input.textContent='';$('attachments').innerHTML='';ui.ghost=null;scheduleRecommend();
    setTimeout(()=>{send.classList.remove('done');send.innerHTML=icon('arrow');updateSend()},900);
  },850);
}
/* role chips: every chip (shelf / inline / focus row) shares one active index */
composer.addEventListener('click',e=>{
  if(e.target.closest('[data-open-picker]')){openPicker();return}
  const chip=e.target.closest('.role');
  if(!chip||chip.dataset.i===undefined)return;
  const before=snapshot();
  ui.activeRole=Number(chip.dataset.i);
  renderRoles();logEvent('pick','点选角色 '+ROLES[ui.activeRole].name);runRecommend();
  toast('已切换视角为 '+ROLES[ui.activeRole].name,{undo:()=>restore(before)});
});
/* attachment popover */
const pop=$('attachPop');
$('attachBtn').addEventListener('click',e=>{e.stopPropagation();pop.classList.toggle('open');$('attachBtn').classList.toggle('pop-open')});
pop.addEventListener('click',e=>{
  const b=e.target.closest('button');if(!b)return;
  const a=document.createElement('span');a.className='attachment';a.dataset.name=b.dataset.file;
  a.innerHTML=b.querySelector('svg').outerHTML+'<span>'+b.dataset.file+'</span><button class="rm" aria-label="移除附件">×</button>';
  $('attachments').appendChild(a);pop.classList.remove('open');$('attachBtn').classList.remove('pop-open');updateSend();
});
$('attachments').addEventListener('click',e=>{
  if(e.target.classList.contains('rm')){e.target.parentElement.remove();updateSend()}
});
document.addEventListener('click',e=>{
  if(!pop.contains(e.target)&&e.target!==$('attachBtn')){pop.classList.remove('open');$('attachBtn').classList.remove('pop-open')}
  if(!$('picker').contains(e.target)&&!e.target.closest('[data-open-picker]'))closePicker();
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'){
    pop.classList.remove('open');$('attachBtn').classList.remove('pop-open');
    if(!ui.pkOpen&&$('recommend').classList.contains('open')){dismissAll()}
  }
});
/* mode chip cycles */
const modeLabels=['工作区内修改','全仓检索','只读分析'];
$('modeBtn').addEventListener('click',()=>{ui.modeIdx=(ui.modeIdx+1)%modeLabels.length;$('modeBtn').querySelector('span').textContent=modeLabels[ui.modeIdx];pulse($('modeBtn'))});
function pulse(el){if(!el)return;el.classList.remove('flash');void el.offsetWidth;el.classList.add('flash')}

/* ---------- simulated plugin: proactive recommendation ---------- */
let recTimer=0,ghostTimer=0;
function scheduleRecommend(){
  clearTimeout(recTimer);clearTimeout(ghostTimer);
  recTimer=setTimeout(runRecommend,state.recDelay);
  ghostTimer=setTimeout(runGhost,state.ghostDelay);
}
/* relevance: occurrence count × keyword specificity, nested keywords counted once */
function scoreAll(text){
  const t=text.toLowerCase();
  return ROLES.map((r,i)=>{
    const kws=[...r.kw].sort((a,b)=>b.length-a.length);
    const hits=[],seen=[];
    let score=0;
    for(const k of kws){
      if(seen.some(s=>s.includes(k)))continue;
      const count=t.split(k).length-1;if(!count)continue;
      seen.push(k);hits.push(k);
      score+=(0.16+0.035*Math.min(k.length,8))*Math.min(count,2);
    }
    return {i,hits,score:Math.min(.97,score)};
  }).filter(c=>c.hits.length).sort((a,b)=>b.score-a.score);
}
/* cold start / false-trigger guards */
function skipReason(text){
  const t=text.trim();
  if(t.length<6)return '输入过短';
  if(t.length>1200)return '长文本（粘贴）';
  const code=(t.match(/[{}[\]();=<>`]/g)||[]).length;
  if(code/t.length>0.12)return '代码片段';
  return '';
}
function confidenceLabel(score){return score>=.8?'高':score>=.5?'中':'低'}
function runRecommend(){
  const text=getInputText();
  const reason=state.proactiveRecommend?skipReason(text):'';
  const raw=!reason?scoreAll(text):[];
  const sig=reason?'skip:'+reason:raw.map(c=>c.i+':'+c.hits.join(',')).join('|');
  if(sig!==ui.recSig){
    ui.recSig=sig;ui.dismissed.clear();
    if(reason)logEvent('skip','未推荐 · '+reason);
    else if(sig)logEvent('recommend','推荐 '+raw.slice(0,3).map(c=>ROLES[c.i].name+' '+Math.round(c.score*100)+'%').join(' / '));
  }
  ui.recScores=new Map(raw.map(c=>[c.i,c.score]));
  const thr=state.recThreshold/100;
  const cands=raw.filter(c=>c.score>=thr&&c.i!==ui.activeRole&&!ui.dismissed.has(c.i)).slice(0,Number(state.recLimit));
  const matched=raw.find(c=>c.i===ui.activeRole&&c.score>=thr);
  const row=(c,actions,extra)=>'<div class="rec-item'+(extra||'')+'"><div class="rec-main"><span class="rec-name">'+ROLES[c.i].name+'</span><span class="rec-why">命中：'+c.hits.join('、')+'</span></div><span class="rec-conf" title="置信度 · '+confidenceLabel(c.score)+'" style="--c:'+Math.round(c.score*100)+'%"><i></i><b>'+Math.round(c.score*100)+'%</b></span><div class="rec-actions">'+actions+'</div></div>';
  const card=$('recommend');
  card.classList.toggle('inline',state.recPlacement==='inline');
  $('recList').innerHTML=cands.length
    ?cands.map(c=>row(c,'<button class="use" data-act="use" data-i="'+c.i+'">采用</button><button data-act="insert" data-i="'+c.i+'">插入到输入</button><button class="rec-x" data-act="dismiss" data-i="'+c.i+'" aria-label="忽略此项">×</button>')).join('')
    :matched?row(matched,'<button data-act="insert" data-i="'+matched.i+'">插入到输入</button>',' matched').replace('<span class="rec-name">','<span class="rec-name">✓ 当前视角已匹配 · '):'';
  card.classList.toggle('open',!ui.pkOpen&&(cands.length>0||Boolean(matched)));
  if(ui.pkOpen)renderPicker();
}
$('recList').addEventListener('click',e=>{
  const b=e.target.closest('[data-act]');if(!b)return;
  const i=Number(b.dataset.i),name=ROLES[i].name,before=snapshot();
  if(b.dataset.act==='use'){ui.activeRole=i;renderRoles();logEvent('accept','采用推荐 '+name);runRecommend();toast('已采用推荐视角 '+name,{undo:()=>restore(before)})}
  if(b.dataset.act==='insert'){insertText('请以「'+name+'」的视角回答：');logEvent('insert','插入视角前缀 '+name);toast('已插入视角前缀',{undo:()=>restore(before)})}
  if(b.dataset.act==='dismiss'){ui.dismissed.add(i);logEvent('dismiss','忽略推荐 '+name);runRecommend()}
});
function dismissAll(){for(const i of ui.recScores.keys())ui.dismissed.add(i);logEvent('dismiss','Esc 忽略全部推荐');runRecommend()}

/* ---------- inline completion: a true grey suffix inside the draft ---------- */
function ghostFor(text){
  const raw=text.replace(/\s+$/,'');
  const tail=raw.replace(/[，。,.、；;：:]+$/,'');
  for(const [tr,tx] of GHOSTS){if(tail.endsWith(tr)&&!raw.endsWith(tr+tx))return {trigger:tr,text:tx}}
  return null;
}
function runGhost(){
  const text=getInputText();
  const g=state.ghostComplete&&text.length<=400&&!skipReason(text)?ghostFor(text):null;
  stripGhost();
  if(g&&(!ui.ghost||ui.ghost.text!==g.text))logEvent('ghost','补全建议「'+g.trigger+'…」');
  ui.ghost=g;
  if(g){
    const span=document.createElement('span');span.className='ghost-inline';span.contentEditable='false';span.textContent=g.text;
    input.appendChild(span);
  }
}

/* ---------- role picker: manual selection over the full catalogue ---------- */
function openPicker(){ui.pkOpen=true;ui.pkIdx=0;$('picker').classList.add('open');$('pickerSearch').value='';$('recommend').classList.remove('open');renderPicker();$('pickerSearch').focus()}
function closePicker(){if(!ui.pkOpen)return;ui.pkOpen=false;$('picker').classList.remove('open');runRecommend()}
function renderPicker(){
  const q=($('pickerSearch').value||'').trim().toLowerCase();
  const items=ROLES.map((r,i)=>({r,i})).filter(({r})=>!q||r.name.toLowerCase().includes(q)||r.desc.toLowerCase().includes(q)||r.kw.some(k=>k.includes(q)));
  ui.pkIdx=Math.min(ui.pkIdx,Math.max(0,items.length-1));
  $('pickerList').innerHTML=items.map(({r,i},idx)=>'<button type="button" class="pk-item'+(i===ui.activeRole?' active':'')+(idx===ui.pkIdx?' focus':'')+'" data-i="'+i+'"><span class="pk-main"><span class="pk-name">'+r.name+'</span><span class="pk-desc">'+r.desc+'</span></span>'+(ui.recScores.has(i)?'<span class="pk-tag">推荐 '+Math.round(ui.recScores.get(i)*100)+'%</span>':'')+'<span class="pk-check">'+(i===ui.activeRole?icon('check'):'')+'</span></button>').join('')||'<div class="pk-empty">没有匹配的角色</div>';
}
function pickItem(i){
  const before=snapshot();
  ui.activeRole=i;closePicker();renderRoles();logEvent('pick','手动选择 '+ROLES[i].name);input.focus();
  toast('已切换视角为 '+ROLES[i].name,{undo:()=>restore(before)});
}
$('pickerList').addEventListener('click',e=>{const b=e.target.closest('.pk-item');if(b)pickItem(Number(b.dataset.i))});
$('pickerList').addEventListener('mousemove',e=>{const b=e.target.closest('.pk-item');if(b&&ui.pkIdx!==Number(b.dataset.i)){ui.pkIdx=Number(b.dataset.i);renderPicker()}});
$('pickerSearch').addEventListener('input',()=>{ui.pkIdx=0;renderPicker()});
$('pickerSearch').addEventListener('keydown',e=>{
  const items=$('pickerList').querySelectorAll('.pk-item'),n=items.length;
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePicker();input.focus();return}
  if(!n)return;
  if(e.key==='ArrowDown'){e.preventDefault();ui.pkIdx=(ui.pkIdx+1)%n;renderPicker()}
  if(e.key==='ArrowUp'){e.preventDefault();ui.pkIdx=(ui.pkIdx-1+n)%n;renderPicker()}
  if(e.key==='Enter'){e.preventDefault();pickItem(Number(items[ui.pkIdx].dataset.i))}
});
$('pickerClose').addEventListener('click',()=>{closePicker();input.focus()});

/* ---------- recommendation event log ---------- */
function esc(s){return String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))}
function logEvent(type,text){
  ui.log.unshift({t:new Date().toLocaleTimeString('zh-CN',{hour12:false}),type,text});
  ui.log=ui.log.slice(0,12);
  const tags={recommend:'推荐',accept:'采用',insert:'插入',dismiss:'忽略',ghost:'补全',acceptGhost:'采纳补全',pick:'手选',skip:'跳过',undo:'撤销',import:'导入'};
  $('recLog').innerHTML=ui.log.map(e=>'<li><span class="lt">'+e.t+'</span><span class="tag tag-'+e.type+'">'+(tags[e.type]||e.type)+'</span><span>'+esc(e.text)+'</span></li>').join('');
}
$('clearLog').addEventListener('click',()=>{ui.log=[];$('recLog').innerHTML=''});

/* ---------- import: validate pasted JSON against the known parameter set ---------- */
$('importBtn').addEventListener('click',()=>{
  let data;
  try{data=JSON.parse($('importBox').value)}catch{toast('参数不是合法 JSON',{error:true});return}
  if(data.schema!==SCHEMA){toast('schema 不匹配：期望 '+SCHEMA,{error:true});return}
  const unknown=Object.keys(data).filter(k=>k!=='schema'&&!(k in defaults));
  const bad=Object.keys(data).filter(k=>k in defaults&&typeof data[k]!==typeof defaults[k]);
  if(unknown.length||bad.length){toast('字段校验失败：'+[...unknown.map(k=>k+' 未知'),...bad.map(k=>k+' 类型错')].join('，'),{error:true});return}
  Object.assign(state,Object.fromEntries(Object.entries(data).filter(([k])=>k in defaults)));
  render();logEvent('import','导入参数 '+(Object.keys(data).length-1)+' 项');toast('参数已应用');
});
$('importBox').addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey))$('importBtn').click()});

/* ---------- metrics ticker ---------- */
let tok=19,cache=13;
setInterval(()=>{
  if(!state.showMetrics)return;
  tok=Math.max(8,Math.min(42,tok+Math.round((Math.random()-.5)*5)));
  cache=Math.max(0,Math.min(96,cache+Math.round((Math.random()-.5)*6)));
  $('tokRate').textContent='◴ '+tok+' tok/s';
  $('cachePct').textContent=cache+'%';
  $('cacheBar').style.width=cache+'%';
},1600);

/* ---------- parameter rendering ---------- */
function render(){
  const chat=$('chat');
  chat.classList.remove('theme-dark','theme-paper');
  if(state.theme==='dark')chat.classList.add('theme-dark');
  if(state.theme==='paper')chat.classList.add('theme-paper');
  composer.classList.remove('layout-inline','layout-shelf','layout-focus');
  composer.classList.add('layout-'+state.layout);
  composer.style.setProperty('--btn-size',state.buttonSize+'px');
  composer.style.setProperty('--chip-height',state.chipHeight+'px');
  composer.style.setProperty('--gap',state.spacing+'px');
  composer.style.setProperty('--radius',state.radius+'px');
  composer.style.setProperty('--font',state.fontSize+'px');
  composer.style.setProperty('--composer-width',state.composerWidth+'%');
  renderRoles();renderActions();
  $('metricsRow').hidden=!state.showMetrics;
  $('recSummary').textContent=state.proactiveRecommend?(state.ghostComplete?'角色 + 补全':'仅角色'):(state.ghostComplete?'仅补全':'关');
  document.querySelectorAll('input[type=checkbox][data-key]').forEach(cb=>{
    const on=Boolean(state[cb.dataset.key]);
    cb.checked=on;cb.setAttribute('aria-checked',String(on));
    const knob=cb.parentElement.querySelector('span.switch');if(knob)knob.setAttribute('aria-checked',String(on));
  });
  $('layoutLabel').textContent=layoutNames[state.layout];
  $('themeLabel').textContent=themeNames[state.theme];
  $('roleModeLabel').textContent=modeNames[state.roleMode];
  $('densityLabel').textContent=densityNames[state.actionDensity];
  $('placementLabel').textContent=placementNames[state.recPlacement];
  $('visibleRolesValue').textContent=state.visibleRoles+' 个';
  $('buttonSizeValue').textContent=state.buttonSize;
  $('chipHeightValue').textContent=state.chipHeight;
  $('spacingValue').textContent=state.spacing;
  $('radiusValue').textContent=state.radius;
  $('fontSizeValue').textContent=state.fontSize;
  $('composerWidthValue').textContent=state.composerWidth;
  $('recLimitValue').textContent=state.recLimit+' 条';
  $('recThresholdValue').textContent=state.recThreshold+'%';
  $('summary').textContent=layoutNames[state.layout]+' · '+themeNames[state.theme]+' · '+modeNames[state.roleMode]+' · '+densityNames[state.actionDensity];
  $('screenLabel').textContent='输入栏 '+state.composerWidth+'% · '+themeNames[state.theme]+'空会话';
  document.querySelectorAll('[data-key]').forEach(control=>{
    const value=state[control.dataset.key];
    if(control.type==='checkbox')control.checked=Boolean(value);
    else control.value=String(value);
    if(control.type==='range')control.style.setProperty('--p',((value-Number(control.min))/(Number(control.max)-Number(control.min))*100)+'%');
  });
  document.querySelectorAll('.group').forEach(g=>{
    const keys=[...g.querySelectorAll('[data-key]')].map(e=>e.dataset.key);
    g.classList.toggle('modified',keys.some(k=>state[k]!==defaults[k]));
  });
  const matched=matchPreset();
  document.querySelectorAll('[data-preset]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.preset===matched)));
  $('presetLabel').textContent=matched?presetNames[matched]:'自定义';
  $('json').value=JSON.stringify({schema:SCHEMA,...state},null,2);
  document.querySelectorAll('[data-key][data-value]').forEach(btn=>btn.setAttribute('aria-pressed',String(state[btn.dataset.key]===btn.dataset.value)));
  runRecommend();runGhost();
  updateSend();
}

/* ---------- control wiring ---------- */
document.querySelectorAll('[data-key][data-value]').forEach(btn=>btn.addEventListener('click',()=>{
  state[btn.dataset.key]=btn.dataset.value;render();pulse(btn.closest('.segmented'));
}));
document.querySelectorAll('select[data-key]').forEach(el=>el.addEventListener('change',()=>{
  state[el.dataset.key]=el.dataset.key==='theme'?el.value:Number(el.value);render();pulse(el);
}));
document.querySelectorAll('input[type=range][data-key]').forEach(el=>el.addEventListener('input',()=>{
  state[el.dataset.key]=Number(el.value);render();
}));
document.querySelectorAll('[data-preset]').forEach(btn=>btn.addEventListener('click',()=>{
  Object.assign(state,presets[btn.dataset.preset]);render();pulse(btn.closest('.segmented'));
}));
document.querySelectorAll('input[type=checkbox][data-key]').forEach(cb=>cb.addEventListener('change',()=>{
  state[cb.dataset.key]=cb.checked;render();pulse(cb.parentElement);
}));
$('reset').addEventListener('click',()=>{
  Object.assign(state,defaults);
  ui.activeRole=1;ui.listening=false;ui.modeIdx=0;ui.dismissed.clear();ui.recSig='';ui.ghost=null;ui.log=[];
  closePicker();$('recLog').innerHTML='';$('importBox').value='';
  $('modeBtn').querySelector('span').textContent=modeLabels[0];
  input.textContent='';$('attachments').innerHTML='';render();
});

/* ---------- copy / download ---------- */
$('copy').addEventListener('click',async()=>{
  const text=$('json').value;
  try{await navigator.clipboard.writeText(text)}catch{const box=$('json');box.focus();box.select();document.execCommand('copy')}
  toast('参数已复制，回到对话粘贴即可。');
});
$('download').addEventListener('click',()=>{
  const blob=new Blob([$('json').value+'\n'],{type:'application/json'});
  const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='composer-design-params.json';a.click();URL.revokeObjectURL(a.href);
});

render();
/* seed a little life: focus hint */
setTimeout(()=>{if(document.activeElement!==input)input.blur()},0);
