// Прямой симплекс-метод

const SIMPLEX_LIMIT = 300;

function iteratePrimalSimplex(
  grid,
  title = 'Начальная таблица',
  finalNote = 'Все Δ ≥ 0 и δ ≥ 0: решение найдено.',
) {
  if (!lpTableau.allNonNegative(grid.right)) {
    throw new Error('Для прямого симплекса нужен допустимый начальный план.');
  }

  for (let step = 0; step <= SIMPLEX_LIMIT; step += 1) {
    const estimates = grid.calculateEstimates();
    const negativeCols = grid.nonbasic.filter(col => !grid.artificial.has(col) && estimates[col].sign < 0);

    if (negativeCols.length === 0) {
      grid.record(title, finalNote);
      return 'optimal';
    }
    if (step === SIMPLEX_LIMIT) break;

    // Ведущий столбец: минимальная отрицательная оценка Δj (при равенстве — меньший индекс)
    let pivotCol = negativeCols[0];
    for (let i = 1; i < negativeCols.length; i += 1) {
      const col = negativeCols[i];
      const cmp = estimates[col].compare(estimates[pivotCol]);
      if (cmp < 0 || (cmp === 0 && col < pivotCol)) pivotCol = col;
    }

    // Ведущая строка: минимальное симплексное отношение δi / aij среди aij > 0
    const pivotColName = grid.variableNames[pivotCol];
    const ratios = [];
    let pivotRow = -1;
    for (let r = 0; r < grid.matrix.length; r += 1) {
      const elem = grid.matrix[r][pivotCol];
      if (elem.sign > 0) {
        const ratio = grid.right[r].over(elem);
        ratios.push(ratio);
        if (pivotRow === -1) {
          pivotRow = r;
        } else {
          const cmp = ratio.compare(ratios[pivotRow]);
          if (cmp < 0 || (cmp === 0 && grid.basic[r] < grid.basic[pivotRow])) {
            pivotRow = r;
          }
        }
      } else {
        ratios.push(null);
      }
    }

    if (pivotRow === -1) {
      const text = `В столбце ${pivotColName} нет положительных элементов: целевая функция не ограничена.`;
      grid.record(title, text, { columnRatios: ratios });
      return 'unbounded';
    }

    const pivotRowName = grid.variableNames[grid.basic[pivotRow]];
    const pivotElement = grid.matrix[pivotRow][pivotCol];
    const explanation =
      `Ведущий столбец ${pivotColName} (наименьшая Δ = ${estimates[pivotCol]}). ` +
      `Ведущая строка ${pivotRowName} (min δ/a = ${ratios[pivotRow]}). ` +
      `Ведущий элемент ${pivotElement}.`;

    grid.record(title, explanation, { columnRatios: ratios, pivot: [pivotRow, pivotCol] });
    grid.recalculateTableau(pivotRow, pivotCol);
    title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
  }

  grid.record(title, 'Достигнут предел пересчётов.');
  return 'limit';
}

function runSimplexMethod(data) {
  const problem = labProblem.parseProblem(data);
  const grid = lpTableau.createGrid(problem, false);
  let result;

  if (grid && lpTableau.allNonNegative(grid.right)) {
    const status = iteratePrimalSimplex(grid);
    result = lpTableau.packResult(problem, grid, status, ['Прямой симплекс']);
  } else if (grid && lpTableau.allNonNegative(grid.calculateEstimates())) {
    const status = labDualSimplex.iterate(grid);
    result = lpTableau.packResult(problem, grid, status, [
      'Начальный план недопустим → двойственный симплекс',
    ]);
  } else {
    const mib = labArtificialBasis.solve(problem);
    result = lpTableau.packResult(problem, mib.table, mib.status, [
      'Нет подходящего допустимого базиса → МИБ',
      'МИБ (фаза I → фаза II)',
    ]);
  }

  let afterTables = [];
  if (result.status === 'optimal') {
    const estimates = result.table.calculateEstimates();
    const nonbasicEstimates = result.table.nonbasic.map(col => estimates[col]);
    afterTables = labReports.tableauProof(result.table.right, nonbasicEstimates);
  }

  return labReports.linearResponse(problem, result, { afterTables });
}

globalThis.labSimplex = { run: runSimplexMethod, iterate: iteratePrimalSimplex };
