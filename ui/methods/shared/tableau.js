const LP_REVERSED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

class SimplexGrid {
  constructor(matrix, right, prices, variableNames, basic, rowSigns, artificial, slackRows, constant) {
    this.matrix = matrix;
    this.right = right;
    this.prices = prices;
    this.variableNames = variableNames;
    this.basic = basic;
    this.artificial = artificial;
    this.slackRows = slackRows;
    this.constant = constant;
    this.nonbasic = [];
    this.originalRows = [];
    this.rowTransform = [];
    this.redundant = [];

    for (let col = 0; col < prices.length; col += 1) {
      if (!basic.includes(col)) this.nonbasic.push(col);
    }
    for (let r = 0; r < right.length; r += 1) {
      this.originalRows.push(r);
      this.rowTransform.push(
        Array.from({ length: right.length }, (_, c) => (r === c ? rowSigns[r] : labMath.zero)),
      );
    }

    this.steps = [];
    this.canonical = labReports.canonicalForm(this);
  }

  getBasicPrices() {
    return this.basic.map(col => this.prices[col]);
  }

  calculateEstimates() {
    const basicPrices = this.getBasicPrices();
    const estimates = [];
    for (let col = 0; col < this.prices.length; col += 1) {
      let sum = labMath.zero;
      for (let r = 0; r < this.matrix.length; r += 1) {
        sum = sum.plus(basicPrices[r].times(this.matrix[r][col]));
      }
      estimates.push(sum.minus(this.prices[col]));
    }
    return estimates;
  }

  calculateObjective() {
    return lpDot(this.getBasicPrices(), this.right).plus(this.constant);
  }

  note(title, explanation) {
    this.steps.push({ title, explanation });
  }

  record(title, explanation, options = {}) {
    const estimates = this.calculateEstimates();
    const value = this.calculateObjective();
    this.steps.push(labReports.tableauSnapshot(this, title, explanation, estimates, value, options));
  }

  recalculateTableau(pivotRow, pivotCol) {
    const pivot = this.matrix[pivotRow][pivotCol];
    if (!pivot.sign) throw new Error('Нулевой разрешающий элемент.');

    const newPivotRow = this.matrix[pivotRow].map(val => val.over(pivot));
    const newPivotRight = this.right[pivotRow].over(pivot);
    const newPivotTransform = this.rowTransform[pivotRow].map(val => val.over(pivot));

    for (let r = 0; r < this.matrix.length; r += 1) {
      if (r === pivotRow) continue;
      const factor = this.matrix[r][pivotCol];
      if (!factor.sign) continue;

      this.matrix[r] = this.matrix[r].map((val, col) => val.minus(factor.times(newPivotRow[col])));
      this.right[r] = this.right[r].minus(factor.times(newPivotRight));
      this.rowTransform[r] = this.rowTransform[r].map((val, c) => val.minus(factor.times(newPivotTransform[c])));
    }

    this.matrix[pivotRow] = newPivotRow;
    this.right[pivotRow] = newPivotRight;
    this.rowTransform[pivotRow] = newPivotTransform;

    const freePos = this.nonbasic.indexOf(pivotCol);
    this.nonbasic[freePos] = this.basic[pivotRow];
    this.basic[pivotRow] = pivotCol;
  }

  extractPoint() {
    const point = Array.from({ length: this.prices.length }, () => labMath.zero);
    for (let r = 0; r < this.basic.length; r += 1) {
      point[this.basic[r]] = this.right[r];
    }
    return point;
  }

  dropRow(rowIndex) {
    this.matrix.splice(rowIndex, 1);
    this.right.splice(rowIndex, 1);
    this.basic.splice(rowIndex, 1);
    this.originalRows.splice(rowIndex, 1);
    this.redundant.push(this.rowTransform.splice(rowIndex, 1)[0]);
  }

  switchToPhaseTwo(originalPrices) {
    const keptCols = [];
    const newIndexByOld = new Map();
    for (let col = 0; col < this.prices.length; col += 1) {
      if (!this.artificial.has(col)) {
        newIndexByOld.set(col, keptCols.length);
        keptCols.push(col);
      }
    }

    this.matrix = this.matrix.map(row => keptCols.map(col => row[col]));
    this.prices = keptCols.map(col => originalPrices[col]);
    this.variableNames = keptCols.map(col => this.variableNames[col]);
    this.basic = this.basic.map(col => newIndexByOld.get(col));
    this.nonbasic = this.nonbasic.filter(col => newIndexByOld.has(col)).map(col => newIndexByOld.get(col));
    this.artificial.clear();
  }
}

function lpDot(left, right) {
  let total = labMath.zero;
  for (let i = 0; i < left.length; i += 1) {
    total = total.plus(left[i].times(right[i]));
  }
  return total;
}

function lpAllNonNegative(values) {
  return values.every(val => val.sign >= 0);
}

function lpCheckRelation(left, relation, right) {
  const cmp = left.compare(right);
  if (relation === '=') return cmp === 0;
  if (relation === '<=') return cmp <= 0;
  return cmp >= 0;
}

function lpIsUnitColumn(matrix, targetRow, col) {
  for (let r = 0; r < matrix.length; r += 1) {
    if (r !== targetRow && matrix[r][col].sign !== 0) return false;
  }
  return true;
}

function lpPickRowSign(problem, row, originalVarCount, allowArtificial) {
  if (allowArtificial) {
    return problem.bounds[row].sign < 0 ? labMath.one.negate() : labMath.one;
  }
  const relation = problem.relations[row];
  if (relation === '>=') return labMath.one.negate();
  if (relation !== '=') return labMath.one;

  for (let col = 0; col < originalVarCount; col += 1) {
    const elem = problem.constraints[row][col];
    if (elem.sign !== 0 && lpIsUnitColumn(problem.constraints, row, col)) {
      return elem.sign > 0 ? labMath.one : labMath.one.negate();
    }
  }
  return labMath.one;
}

function lpCreateGrid(problem, allowArtificial) {
  const rowCount = problem.bounds.length;
  const originalVarCount = problem.objective.length;
  const variableNames = problem.objective.map((_, col) => (
    problem.variableNames ? problem.variableNames[col] : `x${col + 1}`
  ));
  const prices = problem.objective.map(c => (problem.sense === 'max' ? c : c.negate()));

  const basic = Array(rowCount).fill(-1);
  const rowSigns = [];
  const matrix = [];
  const right = [];

  for (let r = 0; r < rowCount; r += 1) {
    const signFactor = lpPickRowSign(problem, r, originalVarCount, allowArtificial);
    rowSigns.push(signFactor);
    matrix.push(problem.constraints[r].map(val => val.times(signFactor)));
    right.push(problem.bounds[r].times(signFactor));
  }

  const artificial = new Set();
  const slackRows = new Map();

  function appendColumn(name, targetRow, coeff) {
    const colIndex = variableNames.length;
    variableNames.push(name);
    prices.push(labMath.zero);
    for (let r = 0; r < rowCount; r += 1) {
      matrix[r].push(r === targetRow ? coeff : labMath.zero);
    }
    return colIndex;
  }

  for (let r = 0; r < rowCount; r += 1) {
    let sign = problem.relations[r];
    if (rowSigns[r].sign < 0) sign = LP_REVERSED_SIGN[sign];
    if (sign === '=') continue;

    const name = `x${variableNames.length + 1}`;
    const coeff = sign === '<=' ? labMath.one : labMath.one.negate();
    const col = appendColumn(name, r, coeff);
    slackRows.set(name, r);
    if (sign === '<=') basic[r] = col;
  }

  for (let r = 0; r < rowCount; r += 1) {
    if (basic[r] !== -1) continue;

    for (let col = 0; col < originalVarCount; col += 1) {
      const elem = matrix[r][col];
      if (elem.sign > 0 && lpIsUnitColumn(matrix, r, col)) {
        matrix[r] = matrix[r].map(val => val.over(elem));
        right[r] = right[r].over(elem);
        rowSigns[r] = rowSigns[r].over(elem);
        basic[r] = col;
        break;
      }
    }

    if (basic[r] !== -1) continue;
    if (!allowArtificial) return null;

    const col = appendColumn(`W${artificial.size + 1}`, r, labMath.one);
    basic[r] = col;
    artificial.add(col);
  }

  return new SimplexGrid(
    matrix, right, prices, variableNames, basic, rowSigns, artificial, slackRows,
    problem.constant ?? labMath.zero,
  );
}

function lpPackResult(problem, table, status, route, restoreFn = null) {
  if (status !== 'optimal') {
    return { table, status, route, point: [], value: null };
  }
  const rawPoint = table.extractPoint().slice(0, problem.objective.length);
  const point = restoreFn ? restoreFn(rawPoint) : rawPoint;
  const value = lpDot(problem.objective, point);
  return { table, status, route, point, value };
}

function lpExpandFree(problem) {
  const freeSet = new Set(problem.free || []);
  const pieces = [];
  const variableNames = [];
  const lines = [];

  for (let j = 0; j < problem.objective.length; j += 1) {
    if (freeSet.has(j)) {
      pieces.push([j, 1], [j, -1]);
      variableNames.push(`x${j + 1}⁺`, `x${j + 1}⁻`);
      lines.push(`x${j + 1} = x${j + 1}⁺ − x${j + 1}⁻, x${j + 1}⁺, x${j + 1}⁻ ≥ 0`);
    } else {
      pieces.push([j, 1]);
      variableNames.push(`x${j + 1}`);
    }
  }

  const expanded = {
    ...problem,
    objective: pieces.map(([j, s]) => (s > 0 ? problem.objective[j] : problem.objective[j].negate())),
    constraints: problem.constraints.map(row => pieces.map(([j, s]) => (s > 0 ? row[j] : row[j].negate()))),
    free: [],
    variableNames,
  };

  function restore(point) {
    const out = Array.from({ length: problem.objective.length }, () => labMath.zero);
    pieces.forEach(([j, s], idx) => {
      const val = point[idx] || labMath.zero;
      out[j] = s > 0 ? out[j].plus(val) : out[j].minus(val);
    });
    return out;
  }

  return { expanded, restore, lines };
}

function lpSolveWithFree(problem, solveFn) {
  if (!problem.free || problem.free.length === 0) return solveFn(problem);
  const { expanded, restore, lines } = lpExpandFree(problem);
  const result = solveFn(expanded);
  const route = ['Замена свободных переменных', ...result.route];
  if (result.status !== 'optimal') {
    return { ...result, route, freeSubstitutions: lines };
  }
  const point = restore(result.point);
  const value = lpDot(problem.objective, point);
  return { ...result, route, point, value, freeSubstitutions: lines };
}

globalThis.lpTableau = {
  SimplexGrid,
  dot: lpDot,
  allNonNegative: lpAllNonNegative,
  checkRelation: lpCheckRelation,
  createGrid: lpCreateGrid,
  packResult: lpPackResult,
  solveWithFree: lpSolveWithFree,
};
