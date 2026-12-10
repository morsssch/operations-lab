// Одновременное решение прямой и двойственной задач двумя способами

function solveLinearAuto(problem) {
  const grid = lpTableau.createGrid(problem, false);
  if (grid && lpTableau.allNonNegative(grid.right)) {
    const status = labSimplex.iterate(grid);
    return lpTableau.packResult(problem, grid, status, ['Прямой симплекс']);
  }
  if (grid && lpTableau.allNonNegative(grid.calculateEstimates())) {
    const status = labDualSimplex.iterate(grid);
    return lpTableau.packResult(problem, grid, status, ['Двойственный симплекс']);
  }
  const mib = labArtificialBasis.solve(problem);
  return lpTableau.packResult(problem, mib.table, mib.status, ['МИБ (фаза I → фаза II)']);
}

function collectSourceColumns(problem, model, table) {
  const originalVarCount = problem.objective.length;
  const rowCount = problem.bounds.length;
  const columns = [];

  for (let col = 0; col < table.variableNames.length; col += 1) {
    if (col < originalVarCount) {
      columns.push(model.columns[col]);
    } else {
      const name = table.variableNames[col];
      const constraintRow = table.slackRows.get(name);
      const coeff = problem.relations[constraintRow] === '<=' ? labMath.one : labMath.one.negate();
      columns.push(Array.from({ length: rowCount }, (_, r) => (r === constraintRow ? coeff : labMath.zero)));
    }
  }
  return columns;
}

function assembleBasisMatrix(columns, basic, rowCount) {
  return Array.from({ length: rowCount }, (_, r) => basic.map(col => columns[col][r]));
}

function multiplyRowVectorByMatrix(vector, matrix, colCount) {
  return Array.from({ length: colCount }, (_, col) => {
    let sum = labMath.zero;
    for (let r = 0; r < vector.length; r += 1) {
      sum = sum.plus(vector[r].times(matrix[r][col]));
    }
    return sum;
  });
}

function invertSquareMatrix(matrix) {
  const size = matrix.length;
  const augmented = matrix.map((row, r) => [
    ...row,
    ...Array.from({ length: size }, (_, c) => (r === c ? labMath.one : labMath.zero)),
  ]);

  const reduced = lpDual.reduceMatrix(augmented, size);
  if (reduced.pivots.length !== size) {
    throw new Error('Базисная матрица вырождена.');
  }
  return reduced.matrix.map(row => row.slice(size));
}

function computeDualTwoWays(problem, primalResult) {
  const model = lpDual.createModel(problem);
  if (primalResult.status !== 'optimal') {
    return { model };
  }

  const table = primalResult.table;
  const originalVarCount = problem.objective.length;
  const rowCount = problem.bounds.length;
  const columns = collectSourceColumns(problem, model, table);

  const rawEstimates = table.calculateEstimates();
  const isMax = problem.sense === 'max';
  const estimates = rawEstimates.map(val => (isMax ? val : val.negate()));
  const prices = table.prices.map(val => (isMax ? val : val.negate()));

  // Способ 2: y* = c_B · B⁻¹
  const basicPrices = table.basic.map(col => prices[col]);
  const basisNames = table.basic.map(col => table.variableNames[col]);
  let basis = null;
  let inverted = null;
  if (table.basic.length === rowCount) {
    basis = assembleBasisMatrix(columns, table.basic, rowCount);
    inverted = invertSquareMatrix(basis);
  }

  const transformMatrix = inverted ?? table.rowTransform;
  const viaMatrix = multiplyRowVectorByMatrix(basicPrices, transformMatrix, rowCount);

  // Способ 1: система уравнений по итоговым оценкам Δj
  const order = [];
  for (let col = originalVarCount; col < columns.length; col += 1) order.push(col);
  for (let col = 0; col < originalVarCount; col += 1) order.push(col);

  const equations = order.map(col => [...columns[col], prices[col].plus(estimates[col])]);
  const system = lpDual.solveEquations(equations, rowCount);
  if (!system.consistent) {
    throw new Error('Оценки итоговой таблицы противоречат друг другу.');
  }

  const viaEstimates = system.solution.slice();
  for (let col = 0; col < rowCount; col += 1) {
    if (!system.pivots.includes(col)) viaEstimates[col] = viaMatrix[col];
  }
  for (let i = 0; i < system.pivots.length; i += 1) {
    const pivotCol = system.pivots[i];
    const eq = system.matrix[i];
    let sumOthers = labMath.zero;
    for (let col = 0; col < rowCount; col += 1) {
      if (col !== pivotCol) sumOthers = sumOthers.plus(eq[col].times(viaEstimates[col]));
    }
    viaEstimates[pivotCol] = eq[rowCount].minus(sumOthers);
  }

  const verification = lpDual.checkPoint(problem, model, viaMatrix);
  const dualValue = lpTableau.dot(problem.bounds, viaMatrix);
  const samePoint = viaMatrix.every((val, i) => val.compare(viaEstimates[i]) === 0);
  const equalObjectives = primalResult.value.compare(dualValue) === 0;

  return {
    model, basis, inverted, basicPrices, viaMatrix, viaEstimates,
    system, prices, estimates, order, equations,
    names: table.variableNames,
    basisNames,
    primalValue: primalResult.value,
    dualValue,
    valid: samePoint && verification.valid && equalObjectives,
  };
}

function runPrimalDualMethod(data) {
  const problem = labProblem.parseProblem(data);
  const primal = solveLinearAuto(problem);
  const pair = computeDualTwoWays(problem, primal);

  const opening = [
    labReports.heading('Двойственная задача'),
    ...pair.model.statement.map(line => labReports.formula(line)),
  ];
  const closing = pair.viaMatrix
    ? [labReports.heading('Прямая и двойственная задачи'), ...labReports.pairReport(pair)]
    : [];

  return labReports.linearResponse(problem, primal, { opening, closing });
}

globalThis.labPrimalDual = { run: runPrimalDualMethod, solveAuto: solveLinearAuto };
