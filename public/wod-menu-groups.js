
(function(){
  'use strict';
  var nav=document.getElementById('navbar');
  var menu=document.getElementById('mobileMenu');
  if(!nav)return;
  var list=nav.querySelector('.nav-links');

  function take(path,label){
    var a=list&&list.querySelector('a[href="'+path+'"]');
    if(a){var copy=a.cloneNode(true);var li=a.closest('li');if(li)li.remove();else a.remove();return copy;}
    var link=document.createElement('a');link.href=path;link.textContent=label;return link;
  }
  function dropdown(title,items){
    var li=document.createElement('li');li.className='nav-dropdown';
    var b=document.createElement('button');b.type='button';b.className='nav-dropdown-toggle';
    b.textContent=title+' ▾';b.setAttribute('aria-expanded','false');
    var panel=document.createElement('div');panel.className='nav-dropdown-panel';
    items.forEach(function(x){panel.appendChild(take(x[0],x[1]));});
    b.addEventListener('click',function(e){
      e.stopPropagation();var open=li.classList.contains('open');
      list.querySelectorAll('.nav-dropdown').forEach(function(d){
        d.classList.remove('open');d.querySelector('button').setAttribute('aria-expanded','false');
      });
      if(!open){li.classList.add('open');b.setAttribute('aria-expanded','true');}
    });
    li.appendChild(b);li.appendChild(panel);list.appendChild(li);
  }

  if(list&&!list.querySelector('.nav-dropdown')){
    dropdown('Ministries',[['/ministries','All Ministries'],['/leadership','Leadership']]);
    dropdown('More',[['/bookshop','Bookshop'],['/gallery','Gallery'],['/check-registration','Check My Registration'],['/contact','Contact']]);
  }

  document.addEventListener('click',function(e){
    if(!e.target.closest('#navbar .nav-dropdown')&&list){
      list.querySelectorAll('.nav-dropdown.open').forEach(function(d){
        d.classList.remove('open');d.querySelector('button').setAttribute('aria-expanded','false');
      });
    }
  });

  if(menu){
    menu.innerHTML='';
    function group(title,items){
      var section=document.createElement('div');section.className='mobile-menu-group';
      var heading=document.createElement('span');heading.className='mobile-menu-group-title';
      heading.textContent=title;section.appendChild(heading);
      items.forEach(function(x){
        var a=document.createElement('a');a.href=x[0];a.textContent=x[1];section.appendChild(a);
      });
      menu.appendChild(section);
    }
    group('Explore',[['/about','About'],['/sermons','Sermons'],['/events','Events']]);
    group('Ministries',[['/ministries','All Ministries'],['/leadership','Leadership']]);
    group('More',[['/bookshop','Bookshop'],['/gallery','Gallery'],['/check-registration','Check My Registration'],['/contact','Contact']]);
  }
})();
