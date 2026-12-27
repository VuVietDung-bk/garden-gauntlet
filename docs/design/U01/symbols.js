// Original U01 silhouettes. All coordinates are normalized to a 24 × 24 cell.
(() => {
  const INK = '#25372b', LEAF = '#6d926d', LIGHT = '#e6ecce', RUST = '#a75e46', GOLD = '#e7c677', SKY = '#a1c5c9';
  function draw(ctx, name, x, y, size) {
    ctx.save();
    ctx.translate(x - size / 2, y - size / 2);
    ctx.scale(size / 24, size / 24);
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.lineWidth = 1.5;
    function line(points, fill = null, stroke = INK) {
      ctx.beginPath();
      points.forEach(([x, y], i) => i === 0 ? ctx.moveTo(x,y) : ctx.lineTo(x,y));
      if (fill) { ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.stroke(); }
    }
    function ellipse(x,y,rx,ry,fill,angle=0,stroke=INK) {
      ctx.beginPath(); ctx.ellipse(x,y,rx,ry,angle,0,Math.PI * 2);
      ctx.fillStyle=fill; ctx.fill();
      if (stroke) { ctx.strokeStyle=stroke; ctx.stroke(); }
    }
    function box(x,y,w,h,fill) {
      ctx.beginPath(); ctx.roundRect(x,y,w,h,1.1); ctx.fillStyle=fill; ctx.fill(); ctx.strokeStyle=INK; ctx.stroke();
    }
    function leaf(x,y,angle,fill=LEAF) { ellipse(x,y,5.4,2.8,fill,angle); }
    function flake(color=INK) {
      for (let i=0; i<3; i++) {
        const a=i*Math.PI/3, dx=Math.cos(a)*8, dy=Math.sin(a)*8;
        line([[12-dx,12-dy],[12+dx,12+dy]],null,color);
      }
    }
    function flag(checked) {
      line([[6,20],[6,4],[19,4],[16,8],[19,12],[6,12]],LIGHT);
      if (checked) line([[10,8],[12,10],[15,6]]);
      line([[4,20],[11,20]]);
    }
    switch (name) {
      case 'start':
        box(3,5,18,13,LIGHT);
        for(const [i,j] of [[0,0],[2,0],[1,1],[3,1]]) {
          ctx.fillStyle=INK; ctx.fillRect(5+i*3.4,7+j*3.5,3.4,3.5);
        }
        break;
      case 'checkpoint': flag(false); break;
      case 'checkpoint-done': flag(true); break;
      case 'gift':
        box(4,9,16,11,LIGHT); box(3,7,18,4,LEAF);
        leaf(9,5,-.18,LIGHT); leaf(15,5,.18,LIGHT); line([[12,7],[12,20]]);
        break;
      case 'debuff':
        line([[12,2],[22,20],[2,20]],'#eac7b1',RUST);
        line([[12,8],[12,14]],null,RUST); ellipse(12,17,.9,.9,RUST,0,null);
        break;
      case 'mixed':
        line([[12,2],[22,12],[12,22],[2,12]],LIGHT);
        line([[12,2],[22,12],[12,22]],'#eac7b1'); line([[12,4],[12,20]]);
        break;
      case 'shop':
        box(5,11,14,9,LIGHT); line([[3,11],[6,5],[18,5],[21,11]],GOLD);
        line([[9,5],[8,11]]); line([[15,5],[16,11]]); line([[10,20],[10,14],[14,14],[14,20]]);
        break;
      case 'meta':
        ellipse(12,12,9,9,'#d8d7e8'); line([[12,4],[12,20]]); line([[4,12],[20,12]]);
        ellipse(12,12,3,8,'#d8d7e8',0); line([[4,12],[20,12]]);
        break;
      case 'regen':
        leaf(12,12,-.7,LIGHT); line([[8,12],[16,12]]); line([[12,8],[12,16]]); break;
      case 'slow':
        ellipse(12,12,9,9,'#e3dfd0'); line([[12,6],[12,12],[8,14]]); break;
      case 'root':
        line([[12,3],[12,13],[8,17],[5,20]]);
        line([[12,13],[15,17],[19,19]]);
        line([[12,13],[12,21]]); leaf(7,8,.5,LEAF); break;
      case 'vulnerable':
        line([[4,5],[12,2],[20,5],[19,15],[12,22],[5,15]],'#eac7b1',RUST);
        line([[12,5],[10,11],[14,12],[11,18]],null,RUST); break;
      case 'disable':
        line([[4,11],[8,5],[16,5],[20,11],[16,19],[8,19]],'#eac7b1'); line([[8,8],[16,16]]); line([[16,8],[8,16]]); break;
      case 'nosniper':
        line([[3,7],[13,7]],null,RUST); line([[6,12],[21,12]],null,RUST); line([[3,17],[16,17]],null,RUST); break;
      case 'detour':
        line([[6,20],[6,10],[16,10],[16,4],[20,8]],null,RUST); line([[16,4],[12,8]],null,RUST); break;
      case 'buildlock':
        box(4,7,16,12,LIGHT); line([[5,20],[19,4]],null,RUST); break;
      case 'rangeboost':
        ellipse(12,12,8,8,LIGHT); ellipse(12,12,3,3,LEAF);
        line([[12,2],[12,7]]); line([[12,17],[12,22]]); break;
      case 'discount':
        line([[4,5],[15,5],[21,11],[11,21],[4,14]],GOLD);
        ellipse(8,9,1.1,1.1,INK,0,null); line([[10,14],[16,14]]); break;
      case 'extramove':
        line([[4,17],[4,11],[9,11],[9,6],[20,6]]);
        line([[17,3],[20,6],[17,9]]); break;
      case 'haste':
        line([[3,7],[9,12],[3,17]]); line([[10,7],[16,12],[10,17]]); break;
      case 'strong':
        line([[4,18],[7,7],[10,7],[13,12],[18,7],[20,9],[19,17]],LEAF); break;
      case 'lucky':
        leaf(8,9,-.9,LEAF); leaf(15,8,.7,LEAF); leaf(13,15,-.7,LEAF); line([[12,13],[10,20]]); break;
      case 'curse':
        line([[11,3],[19,9],[14,12],[20,18],[16,21],[6,15],[9,11],[5,7]],'#e3d3e3',RUST); break;
      case 'unlucky':
        leaf(8,9,-.9,LEAF); leaf(15,8,.7,LEAF); leaf(13,15,-.7,LEAF); line([[12,13],[10,20]]);
        line([[4,21],[20,4]],null,RUST); break;
      case 'poison':
        line([[12,3],[18,11],[18,17],[12,21],[6,17],[6,11]],'#e3d3e3'); ellipse(12,15,2,2,RUST,0); break;
      case 'shield':
      case 'aegis':
        line([[4,5],[12,2],[20,5],[19,15],[12,22],[5,15]],SKY);
        if (name==='aegis') line([[8,11],[11,14],[16,8]]);
        break;
      case 'heal':
        ellipse(12,13,7,7,'#d88170'); leaf(12,5,-.15,LEAF);
        line([[9,13],[15,13]]); line([[12,10],[12,16]]);
        break;
      case 'antidote':
        box(8,3,8,4,INK); box(5,7,14,13,SKY); line([[8,13],[16,13]]); line([[12,10],[12,16]]);
        break;
      case 'swap':
        line([[3,8],[21,8],[17,4]]); line([[21,16],[3,16],[7,20]]); break;
      case 'mine':
        ellipse(12,14,7,6,'#ba8760'); line([[12,8],[12,4],[17,3]]); line([[5,20],[19,20]]); break;
      case 'rocket':
        line([[4,18],[8,9],[20,3],[16,16],[6,21]],'#eac7b1');
        line([[6,16],[14,16],[9,21]]); ellipse(14,10,2,2,LIGHT); break;
      case 'gamble':
        box(4,4,16,16,LIGHT);
        for (const [x,y] of [[8,8],[12,12],[16,16]]) ellipse(x,y,1,1,INK,0,null);
        break;
      case 'blindbox':
        box(4,4,16,16,GOLD); line([[8,9],[10,7],[14,7],[16,9],[16,11],[12,13],[12,15]]);
        ellipse(12,17,1,1,INK,0,null); break;
      case 'pea':
        line([[10,19],[12,10],[15,8]]); leaf(8,16,-.6,LIGHT); leaf(14,17,.55,LEAF);
        ellipse(13,8,6.2,4.1,LEAF); ellipse(17,8,2.2,2.5,LIGHT); ellipse(15,7,.9,.9,INK,0,null);
        break;
      case 'sunbud':
        line([[12,12],[12,21]]); leaf(7,17,.5,LEAF); leaf(16,18,-.55,LEAF);
        for (let i=0;i<8;i++) { const a=i*Math.PI/4; ellipse(12+5*Math.cos(a),8+5*Math.sin(a),2,2,GOLD,0,'#856231'); }
        ellipse(12,8,4.4,4.4,'#a36c3d');
        break;
      case 'potato':
        ellipse(12,14,8,5.5,'#d7af80',-.23);
        ellipse(9,13,1.2,.9,'#865b3b',0,null); ellipse(15,15,1.3,.9,'#865b3b',0,null);
        line([[12,9],[13,5],[17,5]]);
        break;
      case 'wallnut':
        ellipse(12,12,7,9,'#ba8b62'); line([[11,4],[13,7],[11,10],[13,13],[11,16],[12,20]]);
        break;
      case 'snow':
        ellipse(12,12,9,9,SKY); flake('#294955'); break;
      case 'cactus':
        line([[8,20],[8,11],[4,10],[4,6],[7,6],[7,9],[10,9],[10,4],[14,4],[14,12],[17,12],[17,8],[20,8],[20,15],[14,16],[14,20]],LEAF);
        line([[5,20],[17,20]]); break;
      case 'torch':
        line([[9,21],[15,21],[14,13],[18,10],[15,3],[11,8],[9,5],[6,10],[10,13]],GOLD);
        break;
      case 'puff':
        box(9,11,6,8,LIGHT); ellipse(12,9,8,4.5,'#d3d7de'); ellipse(9,8,1,1,INK,0,null);
        break;
      case 'magshroom':
        line([[5,4],[9,4],[9,13],[12,16],[15,13],[15,4],[19,4],[19,15],[16,20],[8,20],[5,15]],'#d6bad1');
        line([[5,8],[9,8]]); line([[15,8],[19,8]]); break;
      case 'thyme':
        line([[6,8],[4,10],[7,11]]); line([[18,16],[20,14],[17,13]]);
        ellipse(12,12,5,7,LIGHT); line([[10,8],[14,8],[10,16],[14,16]]); break;
      default: ellipse(12,12,2,2,'#5d6b57',0,null);
    }
    ctx.restore();
  }
  function paint(root=document) {
    for (const canvas of root.querySelectorAll('canvas[data-mark]')) {
      canvas.width = canvas.height = 48;
      draw(canvas.getContext('2d'), canvas.dataset.mark, 24, 24, 46);
    }
  }
  window.GG_MARKS = { draw, paint };
})();
