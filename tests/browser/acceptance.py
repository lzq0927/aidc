"""Local acceptance check. Run against npm start with python-playwright and Chromium."""
import json
import os
from pathlib import Path
import shutil
import sys
from xml.etree import ElementTree

from playwright.sync_api import sync_playwright

base = 'http://127.0.0.1:8091/#/'
gen = sys.argv[1] if len(sys.argv) > 1 else 'gen2'
assert gen in ('gen1', 'gen2')
output = os.environ.get('AIDC_SHOTS')


def shot(page, name):
    if output:
        page.screenshot(path=Path(output) / f'{gen}-{name}.jpg', quality=90)


def exercise(page):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(240000)
    page.add_init_script(f'localStorage.setItem("aidc.gen","{gen}")')
    page.goto(base)
    page.locator('#ab-origin').click()
    page.locator('#origin input').fill('UPS')
    page.locator('#origin article').first.wait_for()
    page.keyboard.press('Escape')
    page.locator('#origin').wait_for(state='detached')
    print('source search', flush=True)

    def tab(t):
        page.evaluate("t=>location.hash='#/analyze/'+t", t)
        page.locator(f'.wb-body[data-tab="{t}"]').wait_for()

    def button(name):
        return page.get_by_role('button', name=name, exact=True).first

    tab('power')
    if gen == 'gen2':
        device = 'cbu_1_1_A'
        page.locator(f'[data-device="{device}"]').press('Enter')
        page.locator('.pl .ck-par').get_by_text(device, exact=False).first.wait_for(state='attached')
        assert 'CBU A' in page.locator('.pl .ck-par h4').last.inner_text()
    else:
        device = 'ups_1_1_A'
        page.get_by_label('查找设备').fill(device)
        page.locator('.pl-match button').first.click()
        page.locator('.pl-sel').wait_for()
    page.locator('#ab-origin').click()
    page.locator('#origin article').first.wait_for()
    if gen == 'gen2':
        assert 'CBU-hard' in page.locator('#origin article').first.inner_text()
    shot(page, 'sources')
    page.keyboard.press('Escape')
    page.locator('.diagram-tools button').last.click()
    button('放大图纸').click()
    assert page.locator('.diagram-view').evaluate('el=>el.scrollWidth>el.clientWidth')
    page.keyboard.press('Escape')
    page.locator('.diagram-large').wait_for(state='detached')
    with page.expect_download() as save:
        button('导出 SVG').click()
    svg = ElementTree.parse(save.value.path()).getroot()
    assert svg.find('{http://www.w3.org/2000/svg}desc') is not None
    assert device in save.value.path().read_text()
    print('selection, zoom and SVG', flush=True)
    if gen == 'gen2':
        button('注入故障').click()
        button('修复').click()
        button('注入故障').wait_for()
        button('单次后果').click()
    else:
        tab('fault')
        page.locator('.fd-pick button').nth(1).click()
        page.locator('.fd-entry').first.press('Enter')
    page.locator('.im-inputs').wait_for()
    current = page.locator('.im-list .on').get_attribute('data-risk')
    if gen == 'gen2':
        assert current == 'sn-cbu'
    fields = page.locator('.im-inputs input')
    fields.nth(1).fill('-1')
    assert button('保存情景').is_disabled()
    for idx, value in enumerate(['90', '120', '45']):
        fields.nth(idx).fill(value)
    page.locator('.im-hazard input').fill('TEST-45')
    button('保存情景').click()
    assert '在情景目标内' in page.locator('.im-chart-header').inner_text()
    with page.expect_download() as save:
        page.locator('.im-title button').click()
    report = json.loads(save.value.path().read_text())
    record = next(x for x in report['items'] if x['spec']['id'] == current)
    assert record['restore'] == 45 and record['late'] == 0
    assert record['input']['evidence'] == 'TEST-45'
    shot(page, 'recovery')
    page.locator('.im-actions button').last.click()
    page.locator('#stages .im-brief').wait_for()
    assert '已登记参考记录' in page.locator('#stages .im-brief').inner_text()
    print('scenario, export and design', flush=True)
    tab('inbox')
    page.reload()
    page.wait_for_selector('.wb-body[data-tab=inbox] .st-fbs')
    page.evaluate("id=>location.hash='#/design/plan/'+id", current)
    page.locator('#stages .im-brief').wait_for()
    assert '已登记参考记录' in page.locator('#stages .im-brief').inner_text()
    print('reload and cross-stage navigation', flush=True)
    tab('cool')
    if gen == 'gen2':
        page.locator('[data-device="cdu_1_1"]').click()
        assert 'TMU' in page.locator('.pl .ck-par h4').last.inner_text()
    assert 'NaN' not in page.locator('.wb-body').inner_text()
    tab('pfm')
    page.locator('.rl-two select').select_option('60')
    button('注入看过程').click()
    button('取消仿真').click()
    button('注入看过程').click()
    page.locator('.rl-two>div').nth(1).locator('tbody tr').first.wait_for(timeout=600000)
    assert not errors, errors
    print('cooling, worker cancellation and replay', flush=True)
    page.evaluate("location.hash='#/verify/cases'")
    button('运行').click()
    page.get_by_label('本轮仿真进度').wait_for()
    button('取消评测').click()
    button('运行').wait_for()
    assert not page.locator('.st-cmp').count()
    assert not errors, errors
    print('evaluation cancelled before committing results', flush=True)


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=shutil.which('chromium'))
    try:
        exercise(browser.new_page(viewport={'width': 1440, 'height': 900}, locale='zh-CN'))
    finally:
        browser.close()
