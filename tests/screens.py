from playwright.sync_api import sync_playwright
from audit import sandbox
errors=[]
with sandbox() as (url,db), sync_playwright() as api:
 b=api.chromium.launch(executable_path='/usr/bin/chromium',args=['--no-sandbox'])
 for role in ['Admin','Patient','Doctor']:
  p=b.new_page(viewport={'width':1360,'height':860},reduced_motion='reduce')
  p.set_default_timeout(2500)
  p.on('pageerror',lambda e:errors.append(str(e)))
  p.on('console',lambda e:errors.append(e.text[:120]) if e.type=='error' else None)
  def check(name):
   print('Checking',name,flush=True)
   for w in [1360,1024,768,375,320]:
    p.set_viewport_size({'width':w,'height':840})
    p.wait_for_timeout(45)
    if p.evaluate('document.documentElement.scrollWidth')>w:
     errors.append((name,w,p.evaluate("""Array.from(document.querySelectorAll('body *')).filter(x=>x.getBoundingClientRect().right>innerWidth+2).slice(0,3).map(x=>x.tagName+'.'+x.className)""")))
   p.set_viewport_size({'width':1360,'height':860})
  p.goto(url)
  p.set_viewport_size({'width':375,'height':812})
  p.click('#site-menu')
  p.click('#site-links a[href="#workflow"]')
  p.click('header .action')
  p.click('[onclick="openResetModal()"]')
  p.keyboard.press('Escape')
  p.click('[onclick="togglePassword()"]')
  assert p.get_attribute('#password-input','type')=='text'
  p.click('[onclick="togglePassword()"]')
  p.click('[onclick="showLandingView()"]')
  p.evaluate('document.fonts.ready')
  if role=='Admin':check('home')
  p.click('[data-role='+role+']')
  if role=='Admin':check('login')
  p.click('#signin-btn')
  p.wait_for_timeout(500)
  print(p.url)
  if p.locator('#login-error').is_visible():raise RuntimeError(p.inner_text('#login-error'))
  p.set_viewport_size({'width':1360,'height':860})
  p.wait_for_selector('#sidebar')
  for link in p.locator('.nav-link[data-nav]').all():
   tab=link.get_attribute('data-nav')
   link.click()
   p.wait_for_selector('#tab-'+tab)
   p.wait_for_timeout(140)
   check(role+str(tab))
  p.set_viewport_size({'width':375,'height':812})
  p.click('[onclick="toggleMobileNav()"]')
  p.locator('.nav-link[data-nav]').first.click()
  assert not p.is_visible('#sidebar')
  if role=='Admin':
   p.goto(url+'/beds.html')
   p.wait_for_timeout(400)
   check('beds')

 assert not errors,errors
 print("PASS")
