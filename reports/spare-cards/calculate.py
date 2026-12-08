"""Reproduce the spare-card report using only Python's standard library.

Usage: python3 calculate.py [--output data.json]
The exact window probability is for H=T. Annual values are analytic bounds,
not a confidence interval or an estimate of the probability within it.
"""
import argparse
import json
from math import ceil, comb, exp, expm1, factorial, floor, fsum, log1p
from pathlib import Path

from annual_bounds import pair_moment_upper

MAIN_CARDS = 499_712
RATE = 40 / 500_000
TARGET = .999
SIZES = (128, 256, 512, 1024, 2048, 4096)


def poisson_tail(mu, s):
    """P(Poisson(mu) > s), summed directly to avoid subtracting from 1."""
    if mu == 0:
        return 0.0
    term = exp(-mu) * mu ** (s + 1) / factorial(s + 1)
    terms = [term]
    n = s + 1
    while term:
        n += 1
        term *= mu / n
        terms.append(term)
        if term <= fsum(terms) * 1e-17:
            break
    return fsum(terms)


def window_risk(mu, s):
    """Exact single-domain P(max X(t)>s on [0,T]) in stationarity."""
    u = poisson_tail(mu, s)
    probabilities = [exp(-mu) * mu**i / factorial(i) for i in range(s + 1)]
    interior = fsum(probabilities[i] * probabilities[j] * comb(i + j, s + 1) / comb(i + j, i)
                    for i in range(s + 1) for j in range(s + 1) if i + j > s)
    return min(1.0, 2 * u - u * u + interior)


def aggregate_risk(risk, domains):
    return 1.0 if risk >= 1 else -expm1(domains * log1p(-risk))


def evaluate(k, s, *, g=8, repair_days=1.0, rate_scale=1.0, horizon_days=365.0):
    if k <= 0 or MAIN_CARDS % k or s < 0 or not isinstance(s, int) or g <= 0:
        raise ValueError('Require a positive domain size dividing N, integer s >= 0 and g > 0')
    if not 0 < repair_days <= horizon_days or rate_scale < 0:
        raise ValueError('Require H >= T > 0 and nonnegative failure rate')
    m = MAIN_CARDS // k
    rate = k * RATE * rate_scale
    mu = rate * repair_days
    q = aggregate_risk(window_risk(mu, s), m)
    q0 = aggregate_risk(poisson_tail(mu, s), m)
    nu = m * rate * exp(-mu) * mu**s / factorial(s)
    expected = horizon_days * nu
    pair = pair_moment_upper(m, rate, repair_days, s, horizon_days)
    union = max(0.0, 1 - ceil(horizon_days / repair_days) * q)
    crossing = max(0.0, 1 - q0 - expected)
    count = floor((horizon_days / repair_days + 1) / 2)
    alternate = 0.0 if q >= 1 else exp(count * log1p(-q))
    upper = min(alternate, 1 - max(0.0, expected - pair))
    # Keep risk directly: 1 - safety loses tiny positive probabilities near 1.
    risk_lower = max(1.0 if q >= 1 else -expm1(count * log1p(-q)), expected - pair, 0.0)
    risk_upper = min(1.0, ceil(horizon_days / repair_days) * q, q0 + expected)
    return dict(k=k, m=m, s=s, g=g, mu=mu, rate_domain=rate, repair_days=repair_days,
                window_days=repair_days, horizon_days=horizon_days, rate_scale=rate_scale,
                domain_spares=g * s, total_spares=m * g * s, ratio=g * s / k,
                window_safe=1 - q, window_risk=q, point_risk=q0, upcrossings_per_day=nu,
                annual_lower_union=union, annual_lower_cross=crossing,
                annual_lower=max(union, crossing), annual_upper_alternate=alternate,
                annual_upper=upper, annual_pair_moment_upper=pair,
                annual_risk_lower=risk_lower, annual_risk_upper=risk_upper,
                annual_expected_upcrossings=expected)


def minimum(k, horizon='year', **kwargs):
    """First proven sufficient inventory, plus whether necessity is proved."""
    for s in range(65):
        r = evaluate(k, s, **kwargs)
        lower = r['window_safe'] if horizon == 'day' else r['annual_lower']
        if lower >= TARGET:
            previous = evaluate(k, s - 1, **kwargs) if s else None
            upper = (previous['window_safe'] if horizon == 'day' else previous['annual_upper']) if previous else 0
            return r, previous, upper < TARGET
    raise ValueError('No sufficient inventory within the search limit')


def build_data():
    rows = []
    for k in SIZES:
        day, _, _ = minimum(k, 'day')
        year, previous, proven = minimum(k)
        rows.append(dict(k=k, m=MAIN_CARDS // k, day=day, year=year,
                         previous_year=previous, annual_minimum_proven=proven,
                         candidates=[evaluate(k, s) for s in range(11)]))
    sensitivity = []
    for label, kind, detail, k, options in [
        ('基线 · 本域整组替换', '基线', '每次占用8张，固定24小时归还。', 4096, {}),
        ('占备周期缩至12小时', '周期优化', '检测、维修、验收直至可重新分配，完整周期减半。', 4096, {'repair_days': .5}),
        ('占备周期缩至6小时', '周期优化', '收益存在整数台阶，不按时间比例直接折算。', 4096, {'repair_days': .25}),
        ('单卡故障率降低50%', '质量改善', '故障到达率减半；占备周期仍为24小时。', 4096, {'rate_scale': .5}),
        ('替换粒度降至1卡', '架构反事实', '需支持单卡状态恢复和TP/EP重映射，不能仅靠进程迁移。', 4096, {'g': 1}),
        ('两个4K域共享备份池', '架构反事实', '61个池，每池8,192张主卡；改变仅限本域借卡的基线。', 8192, {}),
    ]:
        r, previous, proven = minimum(k, **options)
        sensitivity.append(dict(label=label, kind=kind, detail=detail, result=r,
                                previous=previous, minimum_proven=proven))
    stress = []
    for label, options in [('基线', {}), ('故障率增加25%', {'rate_scale': 1.25}),
                           ('故障率增加50%', {'rate_scale': 1.5}), ('占备周期延至48小时', {'repair_days': 2})]:
        r, _, proven = minimum(4096, **options)
        stress.append(dict(label=label, fixed=evaluate(4096, 7, **options), recommended=r, minimum_proven=proven))
    return dict(
        schema_version=1,
        assumptions=dict(main_cards=MAIN_CARDS, per_card_rate_day=RATE, cluster_rate_day=MAIN_CARDS * RATE,
                         group_cards=8, repair_days=1, annual_days=365, target=TARGET,
                         probability_scope='全群、稳态起始、连续观察期全程无库存短缺；不是训练可用度。',
                         allocation='每域统一配置，备卡额外配置，基线不能跨域借卡。',
                         failure_model='独立泊松故障、确定性并行归还、可用亲和组；均为报告输入假设。',
                         exclusions=['共因故障', '备卡自身失效', '激活失败', '维修排队', '亲和性碎片']),
        rows=rows, four_k=[evaluate(4096, s) for s in range(3, 9)], sensitivity=sensitivity, stress=stress,
        mean_occupied_cards=MAIN_CARDS * RATE * 8,
        sources=['用户提供的备份卡策略分析报告.html；场景假设未经现场数据验证。',
                 'calculate.py 与 annual_bounds.py：独立复算，使用标准库双精度浮点。'])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', default='data.json')
    args = parser.parse_args()
    Path(args.output).write_text(json.dumps(build_data(), ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(f'Wrote {args.output}')
