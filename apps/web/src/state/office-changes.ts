/**
 * Was der Agent im Office-Editor gerade geändert hat und wo das auf dem Bildschirm liegt. Beides weiß nur der Editor:
 * Sein Verlauf nennt jedes betroffene Element (auch bei reiner Formatierung). Lädt er nach einer Änderung an der Datei
 * neu, gibt es keinen Verlauf; dann vergleichen wir den Inhalt. Die Skripte ändern nichts am Dokument.
 */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const script = (body: string) => `(function(){try{${LIB}${body}}catch(e){return null}})()`;

/** a = Editor, w = Ansicht von Word/PowerPoint, d = deren Dokument; Gemerktes liegt bis zum nächsten Mal in a.__bh */
const LIB = `
var a=Asc.editor,w=a.WordControl,d=w&&w.m_oLogicDocument,P=a.editorId===AscCommon.c_oEditorId.Presentation,X=!!a.wb;
function slideOf(s){for(var i=0,c=s;c&&i<12;i++,c=c.parent||c.group){var n=d.Slides.indexOf(c);if(n>=0)return n}return -1}
function up(c){
  for(var i=0;c&&i<16;i++){
    if(!P&&!X&&c.GetPageBounds&&c.GetAbsolutePage&&(c.IsParagraph&&c.IsParagraph()||c.IsTable&&c.IsTable()))return c;
    if((P||X)&&c.spPr&&c.extX!==undefined){while(c.group)c=c.group;return c}
    c=(c.GetParagraph&&c!==c.GetParagraph()&&c.GetParagraph())||c.Paragraph||c.Parent||c.parent||(c.Row&&c.Row.Table)||c.Table;
  }
}
function sheets(){for(var o=[],m=a.wbModel||a.wb.model,i=0;i<m.getWorksheetCount();i++)o.push(m.getWorksheet(i));return o}
function runs(cells){
  var rows={},out=[],open=[];
  cells.forEach(function(c){(rows[c.s+'/'+c.r]=rows[c.s+'/'+c.r]||[]).push(c)});
  Object.keys(rows).forEach(function(k){var l=rows[k].sort(function(p,q){return p.c-q.c}),cur;l.forEach(function(c){if(cur&&c.c<=cur.c2+1)cur.c2=Math.max(cur.c2,c.c);else out.push(cur={s:c.s,r1:c.r,r2:c.r,c1:c.c,c2:c.c})})});
  out.sort(function(p,q){return p.s===q.s?p.r1-q.r1||p.c1-q.c1:p.s<q.s?-1:1}).forEach(function(b){var t=open.filter(function(o){return o.s===b.s&&o.c1===b.c1&&o.c2===b.c2&&o.r2+1===b.r1})[0];if(t)t.r2=b.r2;else open.push(b)});
  return open;
}
function history(){var o=[];(AscCommon.History.Points||[]).forEach(function(p){o=o.concat(p.Items||[])});return o}
function keep(l){a.__bh=l.slice(0,60);return l.length}
`;

/** Vor der Änderung: letzten Eintrag im Verlauf merken. Seine Nummer taugt nicht, der Editor hängt auch an vorhandene an und räumt auf. */
export const REMEMBER = script('var l=history();a.__bhLast=l[l.length-1];return 1');

/** Seither betroffene Elemente merken; liefert ihre Zahl */
export const SINCE = script(`
var items=history();items=items.slice(a.__bhLast?items.lastIndexOf(a.__bhLast)+1:0);a.__bhLast=undefined;
if(X){
  var cell=AscCommonExcel.g_oUndoRedoCell,own=items.filter(function(i){return i.Range&&i.SheetId&&i.Class===cell}),cells=[],shapes=[];
  (own.length?own:items.filter(function(i){return i.Range&&i.SheetId})).slice(0,5000).forEach(function(i){
    var s=(a.wbModel||a.wb.model).getWorksheetById(i.SheetId);if(!s)return;
    for(var r=i.Range.r1;r<=Math.min(i.Range.r2,s.getRowsCount());r++)for(var c=i.Range.c1;c<=Math.min(i.Range.c2,s.getColsCount()-1)&&cells.length<20000;c++)cells.push({s:i.SheetId,r:r,c:c});
  });
  items.forEach(function(i){var t=i.Class&&!i.Range&&up(i.Class),b=t&&t.drawingBase;if(b&&b.from&&b.to&&t.worksheet&&shapes.indexOf(t)<0){shapes.push(t)}});
  return keep(shapes.map(function(t){var b=t.drawingBase;return{s:t.worksheet.getId(),r1:b.from.row,c1:b.from.col,r2:b.to.row,c2:b.to.col}}).concat(runs(cells)));
}
var l=[];items.forEach(function(i){var t=i.Class&&up(i.Class);if(t&&l.indexOf(t)<0&&(P?slideOf(t)>=0:!t.IsUseInDocument||t.IsUseInDocument()))l.push(t)});
return keep(l);`);

/** Inhalt als Liste, um ihn mit dem neu geladenen Stand zu vergleichen */
const CONTENT = `
function content(each){
  if(X)sheets().forEach(function(s){var n=0;s.getRange3(0,0,Math.min(s.getRowsCount(),3000),Math.min(s.getColsCount(),200))._foreachNoEmpty(function(c){if(n++<8000)each(s.getName()+'|'+c.nRow+'|'+c.nCol+'|'+c.getValueForEdit(),{s:s.getId(),r:c.nRow,c:c.nCol})})});
  else if(P)d.Slides.forEach(function(s,n){s.cSld.spTree.forEach(function(t){each([n,Math.round(t.x),Math.round(t.y),Math.round(t.extX),Math.round(t.extY),t.getDocContent&&t.getDocContent()?t.getDocContent().GetText():''].join('|'),t)})});
  else d.GetAllParagraphs({All:true}).slice(0,4000).forEach(function(p){var t=p.GetText().trim();if(t)each(t,p)});
}`;
export const CONTENT_SCRIPT = script(`${CONTENT}var o=[];content(function(k){o.push(k)});return JSON.stringify(o)`);
export const diffScript = (before: string) =>
  script(`${CONTENT}var old={},l=[];${before}.forEach(function(k){old['$'+k]=(old['$'+k]||0)+1});content(function(k,t){if(old['$'+k]>0)old['$'+k]--;else l.push(t)});return keep(X?runs(l):l)`);

/** Rahmen der gemerkten Elemente im Editor-Fenster; go = vorher zur ersten Stelle blättern, falls keine zu sehen ist */
export const boxesScript = (go: boolean) =>
  script(`
var l=a.__bh||[],go=${go};if(!l.length)return '[]';
var el=X?a.wb.canvas:w.m_oEditor.HtmlElement,v=el.getBoundingClientRect(),rects;
function seen(){return rects.filter(function(r){return r&&Math.min(r[3],v.bottom)-Math.max(r[1],v.top)>6&&Math.min(r[2],v.right)-Math.max(r[0],v.left)>6})}
if(X){
  var id=function(){return a.wb.getWorksheet().model.getId()};
  if(go&&!l.some(function(b){return b.s===id()}))a.asc_showWorksheet((a.wbModel||a.wb.model).getWorksheetById(l[0].s).getIndex());
  var here=l.filter(function(b){return b.s===id()}),calc=function(){var ws=a.wb.getWorksheet(),z=AscCommon.AscBrowser.retinaPixelRatio||1,L=function(c){return v.left+ws.getCellLeftRelative(c,0)/z},T=function(r){return v.top+ws.getCellTopRelative(r,0)/z};
    rects=here.map(function(b){return[L(b.c1),T(b.r1),L(b.c2+1),T(b.r2+1)]});v={left:v.left+ws.cellsLeft/z,top:v.top+ws.cellsTop/z,right:v.right,bottom:v.bottom}};
  var full=v;calc();
  if(go&&here.length&&!seen().length){a.wb.getWorksheet().scrollToCell(here[0].r1,here[0].c1);v=full;calc()}
}else{
  var dd=w.m_oDrawingDocument,calc=function(){
    var cx=(v.left+v.right)/2,cy=(v.top+v.bottom)/2,m=dd.ConvertCoordsFromCursor2(cx,cy),o=dd.ConvertCoordsToCursorWR(m.X,m.Y,m.Page),ox=cx-o.X,oy=cy-o.Y;
    var at=function(x1,y1,x2,y2,p){var s=dd.ConvertCoordsToCursorWR(x1,y1,p),e=dd.ConvertCoordsToCursorWR(x2,y2,p);return s.Error||e.Error?null:[s.X+ox,s.Y+oy,e.X+ox,e.Y+oy]};
    rects=l.map(function(t){if(P){var n=slideOf(t);return n===d.CurPage?at(t.x,t.y,t.x+t.extX,t.y+t.extY,n):null}var b=t.GetPageBounds(0);return at(b.Left,b.Top,b.Right,b.Bottom,t.GetAbsolutePage(0))})};
  if(go&&P&&!l.some(function(t){return slideOf(t)===d.CurPage}))w.GoToPage(slideOf(l[0]));
  calc();
  if(go&&!P&&!seen().length){w.GoToPage(l[0].GetAbsolutePage(0));calc();if(!seen().length&&rects[0]&&w.m_oScrollVerApi){w.m_oScrollVerApi.scrollToY(Math.max(0,Math.min(w.m_dScrollY_max,w.m_dScrollY+rects[0][1]-v.top-120)));calc()}}
}
return JSON.stringify(seen().map(function(r){var x=Math.max(r[0],v.left),y=Math.max(r[1],v.top);return{x:x,y:y,width:Math.min(r[2],v.right)-x,height:Math.min(r[3],v.bottom)-y}}))`);

/** Untereinanderliegende Absätze zu einem Rahmen zusammenfassen, sonst flackert bei einem neuen Abschnitt jede Zeile einzeln */
export function mergeBoxes(boxes: Box[]): Box[] {
  const out: Box[] = [];
  for (const b of [...boxes].sort((p, q) => p.y - q.y || p.x - q.x)) {
    const t = out.find((o) => Math.abs(o.x - b.x) < 24 && Math.abs(o.x + o.width - b.x - b.width) < 24 && b.y - (o.y + o.height) < 14 && b.y >= o.y);
    if (!t) {
      out.push({ ...b });
      continue;
    }
    const right = Math.max(t.x + t.width, b.x + b.width);
    t.height = Math.max(t.y + t.height, b.y + b.height) - t.y;
    t.x = Math.min(t.x, b.x);
    t.width = right - t.x;
  }
  return out;
}

const CURSOR = '<svg width="22" height="24" viewBox="0 0 22 24"><path d="M2 2l5.2 17.2 3.6-6.6 7.4-1.5z"/></svg><span class="agent-label">Ändert</span>';
/** So viele Stellen fährt der Zeiger ab; weitere bekommen nur den Rahmen */
const STOPS = 5;
const STEP_MS = 420;
const LINGER_MS = 1900;

/** Zeiger und Rahmen über dem Editor zeigen; stop() räumt sofort auf */
export function showBoxes(layer: HTMLElement, boxes: Box[]): { stop(): void; done: Promise<void> } {
  layer.querySelector('.agent-pointer')?.remove();
  const root = document.createElement('div');
  root.className = 'agent-pointer is-office';
  root.setAttribute('aria-hidden', 'true');
  const cursor = document.createElement('span');
  cursor.className = 'agent-cursor';
  cursor.innerHTML = CURSOR;
  const timers: ReturnType<typeof setTimeout>[] = [];
  let end!: () => void;
  const done = new Promise<void>((r) => (end = r));
  const stop = () => {
    timers.forEach(clearTimeout);
    root.remove();
    end();
  };
  const frame = (b: Box) => {
    const el = document.createElement('span');
    el.className = 'agent-box';
    el.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.width}px;height:${b.height}px`;
    root.prepend(el);
  };
  const visit = (b: Box) => {
    cursor.style.transform = `translate(${b.x + Math.min(b.width * 0.5, 140)}px, ${b.y + Math.min(b.height * 0.6, 40)}px)`;
    frame(b);
  };
  const stops = boxes.slice(0, STOPS);
  visit(stops[0]!);
  root.append(cursor);
  layer.append(root);
  stops.slice(1).forEach((b, i) => timers.push(setTimeout(() => visit(b), STEP_MS * (i + 1))));
  const last = STEP_MS * (stops.length - 1);
  timers.push(setTimeout(() => boxes.slice(STOPS).forEach(frame), last));
  timers.push(setTimeout(stop, last + LINGER_MS));
  return { stop, done };
}
