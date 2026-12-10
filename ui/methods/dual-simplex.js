// Двойственный симплекс-метод (с заменой ограниченных переменных при Δj < 0)

const DUAL_LIMIT = 300;

function iterateDualSimplex(grid, title = 'Начальная таблица') {
  if (!lpTableau.allNonNegative(grid.calculateEstimates())) {
    throw new Error('Для двойственного симплекса необходимы Δj ≥ 0.');
  }

  for (let step = 0; step <= DUAL_LIMIT; step += 1) {
    const negativeRows = [];
    for (let r = 0; r < grid.right.length; r += 1) {
      if (grid.right[r].sign < 0) negativeRows.push(r);
    }

    if (negativeRows.length === 0) {
      grid.record(title, 'Все δ ≥ 0 и Δ ≥ 0: решение найдено.');
      return 'optimal';
    }
    if (step === DUAL_LIMIT) break;

    // Ведущая строка: минимальная отрицательная правая часть δi
    let pivotRow = negativeRows[0];
    for (let i = 1; i < negativeRows.length; i += 1) {
      const r = negativeRows[i];
      const cmp = grid.right[r].compare(grid.right[pivotRow]);
      if (cmp < 0 || (cmp === 0 && grid.basic[r] < grid.basic[pivotRow])) pivotRow = r;
    }

    // Ведущий столбец: максимальное (ближайшее к 0) отношение Δj / aij среди aij < 0
    const pivotRowName = grid.variableNames[grid.basic[pivotRow]];
    const estimates = grid.calculateEstimates();
    const ratios = new Map();
    let pivotCol = -1;
    let bestRatio = null;

    for (const col of grid.nonbasic) {
      const elem = grid.matrix[pivotRow][col];
      if (elem.sign < 0) {
        const ratio = estimates[col].over(elem);
        ratios.set(col, ratio);
        if (pivotCol === -1) {
          pivotCol = col;
          bestRatio = ratio;
        } else {
          const cmp = ratio.compare(bestRatio);
          if (cmp > 0 || (cmp === 0 && col < pivotCol)) {
            pivotCol = col;
            bestRatio = ratio;
          }
        }
      }
    }

    if (ratios.size === 0) {
      const text = `В строке ${pivotRowName} (δ < 0) нет отрицательных элементов: ограничения несовместны.`;
      grid.record(title, text, { rowRatios: ratios });
      return 'infeasible';
    }

    const pivotColName = grid.variableNames[pivotCol];
    const pivotElement = grid.matrix[pivotRow][pivotCol];
    const explanation =
      `Ведущая строка ${pivotRowName} (наименьшая δ = ${grid.right[pivotRow]}). ` +
      `Ведущий столбец ${pivotColName} (max Δ/a = ${bestRatio}). ` +
      `Ведущий элемент ${pivotElement}.`;

    grid.record(title, explanation, { rowRatios: ratios, pivot: [pivotRow, pivotCol] });
    grid.recalculateTableau(pivotRow, pivotCol);
    title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
  }

  grid.record(title, 'Достигнут предел пересчётов.');
  return 'limit';
}

// Приводим ограничения к виду a*x <= b (равенства дают оба направления)
function collectLeqConstraints(problem) {
  const rows = [];
  for (let r = 0; r < problem.constraints.length; r += 1) {
    const coeffs = problem.constraints[r];
    const rhs = problem.bounds[r];
    const sign = problem.relations[r];
    if (sign === '<=') {
      rows.push({ coeffs, rhs });
    } else if (sign === '>=') {
      rows.push({ coeffs: coeffs.map(v => v.negate()), rhs: rhs.negate() });
    } else {
      rows.push({ coeffs, rhs });
      rows.push({ coeffs: coeffs.map(v => v.negate()), rhs: rhs.negate() });
    }
  }
  return rows;
}

// Поиск верхней границы x_col по одному ограничению, паре или сумме нескольких неравенств
function findUpperBoundForVariable(problem, col) {
  const rows = collectLeqConstraints(problem);
  const varCount = problem.objective.length;
  let bestBound = null;

  function testCombination(coeffs, rhs) {
    const pivot = coeffs[col];
    if (pivot.sign <= 0 || rhs.sign < 0) return;
    for (let j = 0; j < varCount; j += 1) {
      if (j !== col && coeffs[j].sign < 0) return;
    }
    const candidate = rhs.over(pivot);
    if (bestBound === null || candidate.compare(bestBound) < 0) {
      bestBound = candidate;
    }
  }

  // 1) Одиночные неравенства
  for (const row of rows) {
    testCombination(row.coeffs, row.rhs);
  }

  // 2) Суммы пар неравенств
  for (let i = 0; i < rows.length; i += 1) {
    for (let k = i + 1; k < rows.length; k += 1) {
      const sumCoeffs = rows[i].coeffs.map((v, j) => v.plus(rows[k].coeffs[j]));
      testCombination(sumCoeffs, rows[i].rhs.plus(rows[k].rhs));
    }
  }

  // 3) Если ещё не нашли — пробуем суммы из 3..6 неравенств
  if (bestBound === null && rows.length >= 3) {
    const maxSize = Math.min(rows.length, rows.length <= 12 ? 6 : 4);
    function searchSums(startIdx, depth, targetDepth, accCoeffs, accRhs) {
      if (depth === targetDepth) {
        testCombination(accCoeffs, accRhs);
        return;
      }
      for (let i = startIdx; i <= rows.length - (targetDepth - depth); i += 1) {
        const nextCoeffs = accCoeffs.map((v, j) => v.plus(rows[i].coeffs[j]));
        searchSums(i + 1, depth + 1, targetDepth, nextCoeffs, accRhs.plus(rows[i].rhs));
      }
    }
    const zeroCoeffs = Array.from({ length: varCount }, () => labMath.zero);
    for (let size = 3; size <= maxSize && bestBound === null; size += 1) {
      searchSums(0, 0, size, zeroCoeffs, labMath.zero);
    }
  }

  return bestBound;
}

function tryDualBoundedShift(problem, initialGrid) {
  const estimates = initialGrid.calculateEstimates();
  const replacedCols = [];

  for (const col of initialGrid.nonbasic) {
    if (estimates[col].sign < 0) {
      if (col >= problem.objective.length) return null;
      replacedCols.push(col);
    }
  }

  const upperBounds = new Map();
  for (const col of replacedCols) {
    const bound = findUpperBoundForVariable(problem, col);
    if (bound === null) return null;
    upperBounds.set(col, bound);
  }

  const varCount = problem.objective.length;
  const variableNames = [];
  const offsets = [];
  const newObjective = [];

  for (let col = 0; col < varCount; col += 1) {
    if (upperBounds.has(col)) {
      variableNames.push(`x${col + 1}′`);
      offsets.push(upperBounds.get(col));
      newObjective.push(problem.objective[col].negate());
    } else {
      variableNames.push(`x${col + 1}`);
      offsets.push(labMath.zero);
      newObjective.push(problem.objective[col]);
    }
  }

  const newConstraints = problem.constraints.map(row => (
    row.map((val, col) => (upperBounds.has(col) ? val.negate() : val))
  ));
  const newRight = problem.constraints.map((row, r) => (
    problem.bounds[r].minus(lpTableau.dot(row, offsets))
  ));
  const newRelations = problem.relations.slice();

  for (const [col, bound] of upperBounds) {
    newConstraints.push(Array.from({ length: varCount }, (_, j) => (j === col ? labMath.one : labMath.zero)));
    newRight.push(bound);
    newRelations.push('<=');
  }

  const objectiveShift = lpTableau.dot(problem.objective, offsets);
  const constant = problem.sense === 'max' ? objectiveShift : objectiveShift.negate();

  const shiftedGrid = lpTableau.createGrid({
    objective: newObjective,
    constraints: newConstraints,
    bounds: newRight,
    relations: newRelations,
    sense: problem.sense,
    variableNames,
    constant,
  }, false);

  if (!shiftedGrid || !lpTableau.allNonNegative(shiftedGrid.calculateEstimates())) {
    return null;
  }

  const substitutions = [];
  for (const [col, bound] of upperBounds) {
    const name = variableNames[col];
    substitutions.push(`x${col + 1} = ${bound} − ${name}, 0 ≤ ${name} ≤ ${bound}`);
  }

  const restore = point => point.map((val, col) => (
    upperBounds.has(col) ? upperBounds.get(col).minus(val) : val
  ));

  return { table: shiftedGrid, substitutions, restore };
}

function solveDualRoute(problem) {
  const initialGrid = lpTableau.createGrid(problem, false);
  if (!initialGrid) {
    const mib = labArtificialBasis.solve(problem);
    return lpTableau.packResult(problem, mib.table, mib.status, [
      'Двойственный симплекс неприменим: нет начального базиса',
      'МИБ (фаза I → фаза II)',
    ]);
  }

  const isPrimalFeasible = lpTableau.allNonNegative(initialGrid.right);
  const isDualFeasible = lpTableau.allNonNegative(initialGrid.calculateEstimates());

  if (isDualFeasible) {
    const label = isPrimalFeasible ? 'Двойственный симплекс (уже оптимально)' : 'Двойственный симплекс';
    const status = iterateDualSimplex(initialGrid);
    return lpTableau.packResult(problem, initialGrid, status, [label]);
  }

  const shifted = tryDualBoundedShift(problem, initialGrid);
  if (shifted) {
    const status = iterateDualSimplex(shifted.table, 'Начальная таблица после замены');
    initialGrid.record('Начальная таблица до замены', 'Есть отрицательные оценки Δ.');
    shifted.table.steps.unshift(...initialGrid.steps);

    const result = lpTableau.packResult(
      problem,
      shifted.table,
      status,
      ['Замена ограниченных переменных → двойственный симплекс'],
      shifted.restore,
    );
    return { ...result, substitutions: shifted.substitutions };
  }

  if (isPrimalFeasible) {
    const status = labSimplex.iterate(initialGrid);
    return lpTableau.packResult(problem, initialGrid, status, [
      'Двойственный симплекс неприменим: Δj < 0 → прямой симплекс',
    ]);
  }

  const mib = labArtificialBasis.solve(problem);
  return lpTableau.packResult(problem, mib.table, mib.status, [
    'Двойственный симплекс неприменим: есть Δj < 0',
    'МИБ (фаза I → фаза II)',
  ]);
}

function runDualSimplexMethod(data) {
  const problem = labProblem.parseProblem(data);
  const result = solveDualRoute(problem);
  const opening = [];
  const beforePlan = [];

  if (result.substitutions) {
    opening.push(
      labReports.heading('Замена ограниченных переменных'),
      labReports.prose('Верхние границы следуют из исходных ограничений и неотрицательности переменных.'),
      ...result.substitutions.map(line => labReports.formula(line)),
    );
    beforePlan.push(labReports.prose('Возвращаемся к исходным переменным по формулам замены.'));
  }

  return labReports.linearResponse(problem, result, { opening, beforePlan });
}

globalThis.labDualSimplex = { run: runDualSimplexMethod, iterate: iterateDualSimplex };
