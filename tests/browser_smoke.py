"""Browser regression for cross-tab persistence and keyboard focus."""
import os, threading
from pathlib import Path
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from functools import partial
from playwright.sync_api import sync_playwright, expect
server=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory=str(Path(__file__).resolve().parents[1])))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=f'http://127.0.0.1:{server.server_port}'
try:
    with sync_playwright() as p:
        opts={'headless':True}
        if os.environ.get('CHROMIUM_PATH'): opts['executable_path']=os.environ['CHROMIUM_PATH']
        browser=p.chromium.launch(**opts)
        ctx=browser.new_context()
        a=ctx.new_page(); b=ctx.new_page()
        a.goto(url); b.goto(url)
        def add_task(page,title):
            page.locator('#title').fill(title)
            page.get_by_role('button',name='Add task').click()
        add_task(a,'First task')
        expect(b.get_by_text('First task',exact=True)).to_be_visible()
        add_task(b,'Second task')
        expect(a.get_by_text('Second task',exact=True)).to_be_visible()
        toggle=a.get_by_role('button',name='Complete First task')
        toggle.focus(); toggle.press('Enter')
        expect(a.get_by_role('button',name='Reopen First task')).to_be_focused()
        expect(b.get_by_role('button',name='Reopen First task')).to_be_visible()
        a.reload()
        expect(a.get_by_role('button',name='Reopen First task')).to_be_visible()
        expect(a.get_by_text('Second task',exact=True)).to_be_visible()
        a.get_by_role('button',name='Remove First task').click()
        expect(a.locator('#filter')).to_be_focused()
        expect(b.get_by_text('First task',exact=True)).to_have_count(0)
        mobile=browser.new_page(viewport={'width':320,'height':780},is_mobile=True,has_touch=True)
        mobile.goto(url)
        assert mobile.evaluate('document.documentElement.scrollWidth <= innerWidth')
        browser.close()
    print('PASS: two-tab task sync, persisted changes on reload, keyboard focus, 320px mobile layout')
finally:
    server.shutdown()
