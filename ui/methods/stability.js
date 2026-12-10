// Анализ устойчивости оптимального базиса

function narrowStabilityRange(current, coeff, interval) {
  let [lower, upper] = interval;
  if (coeff.sign === 0) return [lower, upper];

  const border = current.negate().over(coeff);
  if (coeff.sign > 0) {
    if (lower === null || border.compare(lower) > 0) lower = border;
  } else if (upper === null || border.compare(upper) < 0) {
    upper = border;
  }
  return [lower, upper];
}

function shiftStabilityRange(baseValue, deltaRange) {
  return [
    deltaRange[0] === null ? null : baseValue.plus(deltaRange[0]),
    deltaRange[1] === null ? null : baseValue.plus(deltaRange[1]),
  ];
}

function findPriceIntervals(problem, table) {
  const direction = problem.sense === 'max' ? labMath.one : labMath.one.negate();
  const estimates = table.calculateEstimates();
  const intervals = [];

  for (let col = 0; col < problem.objective.length; col += 1) {
    const price = problem.objective[col];
    const basicRow = table.basic.indexOf(col);
    let range = [null, null];

    if (basicRow === -1) {
      range = narrowStabilityRange(estimates[col], direction.negate(), range);
    } else {
      for (const freeCol of table.nonbasic) {
        const coeff = direction.times(table.matrix[basicRow][freeCol]);
        range = narrowStabilityRange(estimates[freeCol], coeff, range);
      }
    }
    intervals.push(shiftStabilityRange(price, range));
  }

  return intervals;
}

function findRightPartIntervals(problem, table) {
  const intervals = [];

  for (let index = 0; index < problem.bounds.length; index += 1) {
    const bound = problem.bounds[index];
    if (table.redundant.some(row => row[index].sign !== 0)) {
      intervals.push([bound, bound]);
      continue;
    }

    let range = [null, null];
    for (let row = 0; row < table.right.length; row += 1) {
      range = narrowStabilityRange(table.right[row], table.rowTransform[row][index], range);
    }
    intervals.push(shiftStabilityRange(bound, range));
  }

  return intervals;
}

function runStabilityMethod(data) {
  const problem = labProblem.parseProblem(data);
  const result = labPrimalDual.solveAuto(problem);
  const closing = result.status === 'optimal'
    ? labReports.stabilityReport(problem, {
        prices: findPriceIntervals(problem, result.table),
        bounds: findRightPartIntervals(problem, result.table),
      })
    : [];
  return labReports.linearResponse(problem, result, { closing });
}

globalThis.labStability = { run: runStabilityMethod };
