package amm

import (
	"errors"
	"math"
)

var (
	SqrtPi          = math.Sqrt(math.Pi)
	PiPowNegQuarter = math.Pow(math.Pi, -0.25)
	InvSqrt2Pi      = 1.0 / math.Sqrt(2.0*math.Pi)
)

type StrikeQuote struct {
	Strike float64 `json:"strike"`
	Prob   float64 `json:"prob"`
}

type ProbitPoint struct {
	Strike     float64 `json:"strike"`
	LogStrike  float64 `json:"logStrike"`
	MarketProb float64 `json:"marketProb"`
	FittedProb float64 `json:"fittedProb"`
	Residual   float64 `json:"residual"`
	Included   bool    `json:"included"`
}

type ProbitFitResult struct {
	Mu        float64       `json:"mu"`
	Sigma     float64       `json:"sigma"`
	RSquared  float64       `json:"rSquared"`
	UsedCount int           `json:"usedCount"`
	Points    []ProbitPoint `json:"points"`
}

type TradeQuote struct {
	CollateralMicro uint64  `json:"collateralMicro"`
	FeeMicro        uint64  `json:"feeMicro"`
	TotalInMicro    uint64  `json:"totalInMicro"`
	XHint           float64 `json:"xHint"`
	NewtonMaxLoss   float64 `json:"newtonMaxLoss"`
	CertCollateral  float64 `json:"certCollateral"`
	PeakOld         float64 `json:"peakOld"`
	PeakNew         float64 `json:"peakNew"`
	SigmaMin        float64 `json:"sigmaMin"`
	Intervals       int     `json:"intervals"`
}

func StdNormalPDF(z float64) float64 {
	return InvSqrt2Pi * math.Exp(-0.5*z*z)
}

func StdNormalCDF(z float64) float64 {
	return 0.5 * math.Erfc(-z/math.Sqrt2)
}

// StdNormalInvCDF computes Φ⁻¹(p) via Acklam's rational approximation.
func StdNormalInvCDF(p float64) (float64, error) {
	if !(p > 0 && p < 1) {
		return 0, errors.New("p must be in (0, 1)")
	}
	const (
		a1 = -3.969683028665376e+01
		a2 = 2.209460984245205e+02
		a3 = -2.759285104469687e+02
		a4 = 1.383577518672690e+02
		a5 = -3.066479806614716e+01
		a6 = 2.506628277459239e+00

		b1 = -5.447609879822406e+01
		b2 = 1.615858368580409e+02
		b3 = -1.556989798598866e+02
		b4 = 6.680131188771972e+01
		b5 = -1.328068155288572e+01

		c1 = -7.784894002430293e-03
		c2 = -3.223964580411365e-01
		c3 = -2.400758277161838e+00
		c4 = -2.549732539343734e+00
		c5 = 4.374664141464968e+00
		c6 = 2.938163982698783e+00

		d1 = 7.784695709041462e-03
		d2 = 3.224671290700398e-01
		d3 = 2.445134137142996e+00
		d4 = 3.754408661907416e+00
	)
	const pLow = 0.02425
	const pHigh = 1 - pLow

	if p < pLow {
		q := math.Sqrt(-2 * math.Log(p))
		return (((((c1*q+c2)*q+c3)*q+c4)*q+c5)*q + c6) / ((((d1*q+d2)*q+d3)*q+d4)*q + 1), nil
	}
	if p <= pHigh {
		q := p - 0.5
		r := q * q
		return ((((((a1*r+a2)*r+a3)*r+a4)*r+a5)*r + a6) * q) / (((((b1*r+b2)*r+b3)*r+b4)*r+b5)*r + 1), nil
	}
	q := math.Sqrt(-2 * math.Log(1-p))
	return -(((((c1*q+c2)*q+c3)*q+c4)*q+c5)*q + c6) / ((((d1*q+d2)*q+d3)*q+d4)*q + 1), nil
}

func ComputeInitialK(b0, tau0, gamma float64) float64 {
	return gamma * b0 * math.Sqrt(tau0*SqrtPi)
}

func ComputeSigmaMin(k, b float64) float64 {
	r := k / b
	return (r * r) / SqrtPi
}

func ComputePeak(k, sigma float64) float64 {
	return (k * PiPowNegQuarter) / math.Sqrt(sigma)
}

func EvalCurve(x, mu, sigma, k float64) float64 {
	a := ComputePeak(k, sigma)
	z := (x - mu) / sigma
	return a * math.Exp(-0.5*z*z)
}

func evalCurveDerivs(x, mu, sigma, k float64) (f, df, d2f float64) {
	f = EvalCurve(x, mu, sigma, k)
	invS := 1.0 / sigma
	z := (x - mu) * invS
	df = -z * invS * f
	d2f = (z*z - 1.0) * invS * invS * f
	return f, df, d2f
}

func EvalLoss(x, fromMu, fromSigma, toMu, toSigma, k float64) float64 {
	return EvalCurve(x, fromMu, fromSigma, k) - EvalCurve(x, toMu, toSigma, k)
}

func EvalTradePayoffDelta(x, fromMu, fromSigma, toMu, toSigma, k float64) float64 {
	return EvalCurve(x, toMu, toSigma, k) - EvalCurve(x, fromMu, fromSigma, k)
}

func TimeDecayScale(u float64) float64 {
	if u <= 0 {
		return 0
	}
	if u >= 1 {
		return 1
	}
	return u * math.Sqrt(math.Sqrt(u))
}

func ComputeRho(mu1, sigma1, mu2, sigma2 float64) float64 {
	s1Sq := sigma1 * sigma1
	s2Sq := sigma2 * sigma2
	sumSq := s1Sq + s2Sq
	dm := mu1 - mu2
	pre := math.Sqrt((2.0 * sigma1 * sigma2) / sumSq)
	return pre * math.Exp(-(dm*dm)/(2.0*sumSq))
}

func ComputeFee(mu1, sigma1, mu2, sigma2, k, feeRate float64) float64 {
	rho := ComputeRho(mu1, sigma1, mu2, sigma2)
	diff := math.Max(0, 2.0*(1.0-rho))
	return feeRate * k * math.Sqrt(diff)
}

func FindMaxLossNewton(fromMu, fromSigma, toMu, toSigma, k float64) (xStar, maxLoss float64) {
	if math.Abs(fromMu-toMu) < 1e-15 && math.Abs(fromSigma-toSigma) < 1e-15 {
		return fromMu, 0
	}

	const N = 128
	xMin := fromMu - 8.0*fromSigma
	xMax := fromMu + 8.0*fromSigma
	step := (xMax - xMin) / float64(N)

	var vals [N + 1]float64
	bestIdx := 0
	for i := 0; i <= N; i++ {
		vals[i] = EvalLoss(xMin+float64(i)*step, fromMu, fromSigma, toMu, toSigma, k)
		if vals[i] > vals[bestIdx] {
			bestIdx = i
		}
	}

	starts := make([]float64, 0, 8)
	for i := 1; i < N; i++ {
		if vals[i] >= vals[i-1] && vals[i] >= vals[i+1] && vals[i] > 0 {
			starts = append(starts, xMin+float64(i)*step)
		}
	}
	starts = append(starts, xMin+float64(bestIdx)*step, fromMu)

	bestX := xMin + float64(bestIdx)*step
	bestVal := math.Max(0, vals[bestIdx])
	minSig := math.Min(fromSigma, toSigma)

	for _, x0 := range starts {
		x := x0
		for iter := 0; iter < 32; iter++ {
			f, df, d2f := evalCurveDerivs(x, fromMu, fromSigma, k)
			g, dg, d2g := evalCurveDerivs(x, toMu, toSigma, k)
			d1 := df - dg
			d2 := d2f - d2g

			if math.Abs(d1) < 1e-14*math.Max(1.0, f) {
				break
			}

			var xNext float64
			if d2 < -1e-18 {
				dx := -d1 / d2
				maxStep := 0.5 * minSig
				if math.Abs(dx) > maxStep {
					if dx > 0 {
						dx = maxStep
					} else {
						dx = -maxStep
					}
				}
				xNext = x + dx
			} else {
				gradScale := 0.25 * minSig
				if d1 > 0 {
					xNext = x + gradScale
				} else {
					xNext = x - gradScale
				}
			}

			curLoss := f - g
			nextLoss := EvalLoss(xNext, fromMu, fromSigma, toMu, toSigma, k)
			alpha := 0.5
			for nextLoss < curLoss && alpha >= 1.0/1024.0 {
				xNext = x + alpha*(xNext-x)
				nextLoss = EvalLoss(xNext, fromMu, fromSigma, toMu, toSigma, k)
				alpha *= 0.5
			}

			if math.Abs(xNext-x) < 1e-13*math.Max(1.0, fromSigma) {
				x = xNext
				break
			}
			x = xNext
		}

		val := EvalLoss(x, fromMu, fromSigma, toMu, toSigma, k)
		if val > bestVal {
			bestVal = val
			bestX = x
		}
	}

	return bestX, bestVal
}

func ComputeMaxLossCertificate(fromMu, fromSigma, toMu, toSigma, k, xHint float64) (collateral float64, intervals int) {
	if math.Abs(fromMu-toMu) < 1e-15 && math.Abs(fromSigma-toSigma) < 1e-15 {
		return 0, 64
	}
	const R = 8.0
	const minIntervals = 64
	const maxIntervals = 96

	peakOld := ComputePeak(k, fromSigma)
	peakNew := ComputePeak(k, toSigma)

	span := 2.0 * R * fromSigma
	targetStep := math.Min(fromSigma, toSigma) / 4.0
	rawIntervals := int(math.Ceil(span / targetStep))
	intervals = rawIntervals
	if intervals < minIntervals {
		intervals = minIntervals
	}
	if intervals > maxIntervals {
		intervals = maxIntervals
	}
	step := span / float64(intervals)
	xStart := fromMu - R*fromSigma

	gridMax := 0.0
	for i := 0; i <= intervals; i++ {
		d := EvalLoss(xStart+float64(i)*step, fromMu, fromSigma, toMu, toSigma, k)
		if d > gridMax {
			gridMax = d
		}
	}

	m := peakOld/(fromSigma*fromSigma) + peakNew/(toSigma*toSigma)
	curvatureSlack := (m * step * step) / 8.0
	tailBound := peakOld * math.Exp(-0.5*R*R)
	hintLoss := math.Max(0, EvalLoss(xHint, fromMu, fromSigma, toMu, toSigma, k))

	gridUpper := math.Max(gridMax+curvatureSlack, tailBound)
	rawCollateral := math.Max(hintLoss, gridUpper)
	return math.Min(peakOld, rawCollateral), intervals
}

func QuoteTrade(fromMu, fromSigma, toMu, toSigma, k, b, feeRate float64) TradeQuote {
	xHint, newtonMax := FindMaxLossNewton(fromMu, fromSigma, toMu, toSigma, k)
	cert, intervals := ComputeMaxLossCertificate(fromMu, fromSigma, toMu, toSigma, k, xHint)
	fee := ComputeFee(fromMu, fromSigma, toMu, toSigma, k, feeRate)

	colMicro := uint64(math.Ceil(cert))
	feeMicro := uint64(math.Ceil(fee))

	return TradeQuote{
		CollateralMicro: colMicro,
		FeeMicro:        feeMicro,
		TotalInMicro:    colMicro + feeMicro,
		XHint:           xHint,
		NewtonMaxLoss:   newtonMax,
		CertCollateral:  cert,
		PeakOld:         ComputePeak(k, fromSigma),
		PeakNew:         ComputePeak(k, toSigma),
		SigmaMin:        ComputeSigmaMin(k, b),
		Intervals:       intervals,
	}
}

func FitProbitFromStrikes(strikes []StrikeQuote) (*ProbitFitResult, error) {
	type validPt struct {
		logK float64
		z    float64
	}
	valid := make([]validPt, 0, len(strikes))
	for _, s := range strikes {
		if s.Strike > 0 && s.Prob >= 0.02 && s.Prob <= 0.98 {
			z, err := StdNormalInvCDF(s.Prob)
			if err != nil {
				continue
			}
			valid = append(valid, validPt{logK: math.Log(s.Strike), z: z})
		}
	}
	if len(valid) < 2 {
		return nil, errors.New("need at least 2 strikes with probability in [0.02, 0.98]")
	}

	n := float64(len(valid))
	var sumX, sumY float64
	for _, pt := range valid {
		sumX += pt.logK
		sumY += pt.z
	}
	meanX := sumX / n
	meanY := sumY / n

	var covXY, varX float64
	for _, pt := range valid {
		dx := pt.logK - meanX
		dy := pt.z - meanY
		covXY += dx * dy
		varX += dx * dx
	}
	if varX <= 0 {
		return nil, errors.New("strikes must have distinct prices")
	}
	slope := covXY / varX
	if slope >= 0 {
		return nil, errors.New("invalid strike probabilities: P(X > K) must decrease with K")
	}
	intercept := meanY - slope*meanX
	sigma := -1.0 / slope
	mu := intercept * sigma

	var ssTot, ssRes float64
	for _, pt := range valid {
		yHat := (mu - pt.logK) / sigma
		ssTot += (pt.z - meanY) * (pt.z - meanY)
		ssRes += (pt.z - yHat) * (pt.z - yHat)
	}
	r2 := 1.0
	if ssTot > 0 {
		r2 = 1.0 - ssRes/ssTot
	}

	points := make([]ProbitPoint, 0, len(strikes))
	for _, s := range strikes {
		logK := math.Log(s.Strike)
		fitted := StdNormalCDF((mu - logK) / sigma)
		points = append(points, ProbitPoint{
			Strike:     s.Strike,
			LogStrike:  logK,
			MarketProb: s.Prob,
			FittedProb: fitted,
			Residual:   s.Prob - fitted,
			Included:   s.Strike > 0 && s.Prob >= 0.02 && s.Prob <= 0.98,
		})
	}

	return &ProbitFitResult{
		Mu:        mu,
		Sigma:     sigma,
		RSquared:  r2,
		UsedCount: len(valid),
		Points:    points,
	}, nil
}
