"""Exercise the WebGL floor selector, visual object IDs and Escape navigation on npm start."""
import os
from pathlib import Path
import shutil

from playwright.sync_api import sync_playwright


def verify_twin(page):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(900000)
    page.goto('http://127.0.0.1:8091/#/twin/sn/1-1')
    page.wait_for_function("window.twin && twin.view.level==='sn' && !twin.tween")
    assert page.evaluate("""twin.aisles.ids.includes('1-1') && !twin.croot.g.visible &&
        twin.scene.background===twin.sectionBackground""")
    if 'AIDC_SHOTS' in os.environ:
        page.screenshot(path=Path(os.environ['AIDC_SHOTS'])/'aisle.jpg', quality=94)
    for floor in [2, 0, 3, 1]:
        page.locator('#floor-nav summary').click()
        page.locator(f'#floor-list [data-f="{floor}"]').click()
        page.wait_for_function('f=>twin.view.floor===f && !twin.tween', arg=floor)
        shown = page.evaluate('Object.values(twin.rootOf(twin.view.pod).floors).map(v=>v.visible)')
        assert sum(shown) == 1 and shown[floor], shown
        assert page.evaluate('!twin.croot.g.visible')
        if 'AIDC_SHOTS' in os.environ:
            page.screenshot(path=Path(os.environ['AIDC_SHOTS'])/f'floor{floor}.jpg', quality=90)
    page.locator('#btn-top').click()
    page.wait_for_function('twin.top && twin.view.floor===1 && !twin.tween')
    page.keyboard.press('Escape')
    page.wait_for_function('twin.view.floor===null && !twin.tween && twin.croot.g.visible')
    assert page.evaluate('Object.values(twin.rootOf(twin.view.pod).floors).every(v=>v.visible)')
    assert page.evaluate('twin.scene.background===twin.exteriorSky')
    assert not errors, errors


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which('chromium'), args=['--enable-unsafe-swiftshader'])
    try:
        verify_twin(browser.new_page(viewport={'width': 1200, 'height': 800}, locale='zh-CN'))
    finally:
        browser.close()
