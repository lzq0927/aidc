"""Analytic annual bounds for stationary Poisson demand with fixed holding time.

No Monte Carlo, numerical quadrature, or third-party dependencies. Times are days.
See README.md and the report's derivation for the two-arrival probability.
"""
from math import exp, factorial, fsum


def pair_moment_upper(domains, rate, repair_days, groups, horizon_days):
    """Upper bound on E[C(C-1)]/2, where C counts capacity upcrossings.

    For 0 < t < T, condition on arrivals at 0 and t. Split the other arrivals
    into B=(-T,t-T], A=(t-T,0), D=(0,t). Both are upcrossings exactly when
    B+A=s and A+D+1=s. Thus A=c, B=s-c, D=s-c-1, for 0 <= c < s.
    The joint probability is exp(-rate*(T+t)) times a positive polynomial.
    Replacing exp(-rate*t) by 1 bounds its integral from above. Integrate
    each monomial with the beta integral, retaining the (H-t) factor.
    Beyond T, and between different domains, the events are independent.
    """
    if horizon_days < repair_days or min(domains, repair_days) <= 0 or rate < 0 or groups < 0:
        raise ValueError('Require H >= T > 0, M > 0, rate >= 0 and s >= 0')
    mu = rate * repair_days
    p = exp(-mu) * mu**groups / factorial(groups)
    intensity = rate * p
    mean = domains * horizon_days * intensity
    overlap = fsum(
        mu ** (2 * groups - c)
        * factorial(2 * groups - 2 * c - 1)
        / (factorial(groups - c) * factorial(groups - c - 1) * factorial(2 * groups - c))
        * (horizon_days - repair_days * (2 * groups - 2 * c) / (2 * groups - c + 1))
        for c in range(groups)
    )
    # Subtract the independent contribution already counted over 0 < t < T.
    return max(0.0, mean * mean / 2 + domains * rate * exp(-mu) * overlap
               - domains * intensity**2 * (horizon_days * repair_days - repair_days**2 / 2))
