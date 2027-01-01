/* lettore XML minimo, per gli strumenti fuori dal browser */
class El{constructor(n){this.localName=n;this.nodeName=this.tagName=n;this.nodeType=1;this.childNodes=[];this.a={};}
 get firstChild(){const k=this.childNodes;for(let i=0;i<k.length;i++)k[i].nextSibling=k[i+1]||null;return k[0]||null;}
 get children(){return this.childNodes.filter(c=>c.nodeType===1);} get textContent(){return this.childNodes.map(c=>c.nodeType===3?c.data:c.textContent).join('');}
 getAttribute(k){return k in this.a?this.a[k]:null;} hasAttribute(k){return k in this.a;}
 getElementsByTagName(n){const o=[];const f=e=>{for(const c of e.children){if(n==='*'||c.localName===n)o.push(c);f(c);}};f(this);return o;} get documentElement(){return this.children[0];}}
class DOMParser{parseFromString(s){const root=new El('#doc');root.nodeType=9;const st=[root],un=t=>t.replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&apos;/g,"'").replace(/&amp;/g,'&');
 for(const m of s.matchAll(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/([\w:-]+)\s*>|<([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g)){const top=st[st.length-1];
  if(m[1])st.pop();else if(m[2]){const e=new El(m[2]);for(const q of m[3].matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))e.a[q[1]]=un(q[2]??q[3]);top.childNodes.push(e);if(!m[4])st.push(e);}else if(m[5]&&st.length>1)top.childNodes.push({nodeType:3,data:un(m[5])});}
 return root;}}

module.exports={DOMParser};
