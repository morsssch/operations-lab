globalThis.labStability = (() => {
  const { zero, one } = labMath;
  const { parseProblem } = labProblem;
  const { stabilityReport, linearResponse, canonicalForm, tableauSnapshot } = labReports;

  const MAX_STEPS = 300;
  const FLIPPED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

  function run(data) {
    const problem = parseProblem(data);
    const result = solvePrimalProblem(problem);
    const closing = result.status === 'optimal'
      ? stabilityReport(problem, analyzeStability(problem, result.table))
      : [];
    return linearResponse(problem, result, { closing });
  }

  // расчет интервалов устойчивости оптимального базиса для cj и bi
  function analyzeStability(problem, table) {
    const prices = findObjectiveIntervals(problem, table);
    const bounds = findBoundIntervals(problem, table);
    return { prices, bounds };
  }

  // интервалы устойчивости для коэффициентов целевой функции cj
  function findObjectiveIntervals(problem, table) {
    const direction = problem.sense === 'max' ? one : one.negate();
    const estimates = table.calculateEstimates();
    const intervals = [];

    for (let col = 0; col < problem.objective.length; col += 1) {
      const price = problem.objective[col];
      const basicRow = table.basic.indexOf(col);
      let deltaRange = [null, null];

      if (basicRow === -1) {
        // свободная переменная влияет только на свою оценку дельта
        deltaRange = narrowInterval(estimates[col], direction.negate(), deltaRange);
      } else {
        // базисная переменная влияет на оценки всех свободных переменных
        for (let i = 0; i < table.nonbasic.length; i += 1) {
          const freeCol = table.nonbasic[i];
          const coeff = direction.times(table.matrix[basicRow][freeCol]);
          deltaRange = narrowInterval(estimates[freeCol], coeff, deltaRange);
        }
      }

      intervals.push(shiftInterval(price, deltaRange));
    }

    return intervals;
  }

  // интервалы устойчивости для правых частей ограничений bi
  function findBoundIntervals(problem, table) {
    const intervals = [];

    for (let index = 0; index < problem.bounds.length; index += 1) {
      const bound = problem.bounds[index];

      // если строка была линейно зависимой и удалилась сдвигать правую часть нельзя
      let isDependent = false;
      for (let i = 0; i < table.redundant.length; i += 1) {
        if (table.redundant[i][index].sign !== 0) {
          isDependent = true;
          break;
        }
      }
      if (isDependent) {
        intervals.push([bound, bound]);
        continue;
      }

      // правые части итоговой таблицы должны оставаться неотрицательными
      let deltaRange = [null, null];
      for (let row = 0; row < table.right.length; row += 1) {
        const coeff = table.rowTransform[row][index];
        deltaRange = narrowInterval(table.right[row], coeff, deltaRange);
      }

      intervals.push(shiftInterval(bound, deltaRange));
    }

    return intervals;
  }

  // решает неравенство current плюс coeff умножить на t больше или равно 0
  function narrowInterval(current, coeff, interval) {
    let lower = interval[0];
    let upper = interval[1];

    if (coeff.sign === 0) {
      return [lower, upper];
    }

    const border = current.negate().over(coeff);
    if (coeff.sign > 0) {
      if (lower === null || border.compare(lower) > 0) {
        lower = border;
      }
    } else {
      if (upper === null || border.compare(upper) < 0) {
        upper = border;
      }
    }

    return [lower, upper];
  }

  function shiftInterval(baseValue, deltaRange) {
    const lower = deltaRange[0] === null ? null : baseValue.plus(deltaRange[0]);
    const upper = deltaRange[1] === null ? null : baseValue.plus(deltaRange[1]);
    return [lower, upper];
  }

  function solvePrimalProblem(problem) {
    let table = buildInitialTableau(problem, false);
    let status;
    const route = [];

    if (table && allNonNegative(table.right)) {
      route.push('Прямой симплекс');
      status = runPrimalSimplex(table);
    } else if (table && allNonNegative(table.calculateEstimates())) {
      route.push('Двойственный симплекс');
      status = runDualSimplex(table);
    } else {
      route.push('МИБ (фаза I → фаза II)');
      const mib = solveByArtificialBasis(problem);
      table = mib.table;
      status = mib.status;
    }

    return buildResult(problem, table, status, route);
  }

  function runPrimalSimplex(
    table,
    title = 'Начальная таблица',
    finalNote = 'Все Δ ≥ 0 и δ ≥ 0: решение найдено.',
  ) {
    if (!allNonNegative(table.right)) {
      throw new Error('Для прямого симплекса нужен допустимый начальный план.');
    }

    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const estimates = table.calculateEstimates();
      const negativeCols = [];
      for (let i = 0; i < table.nonbasic.length; i += 1) {
        const col = table.nonbasic[i];
        if (!table.artificial.has(col) && estimates[col].sign < 0) {
          negativeCols.push(col);
        }
      }

      if (negativeCols.length === 0) {
        table.record(title, finalNote);
        return 'optimal';
      }
      if (step === MAX_STEPS) break;

      const basisKey = getBasisKey(table.basic);
      if (!useBlandRule && visitedBases.has(basisKey)) {
        useBlandRule = true;
        table.note('Переход к правилу Бланда', 'Базис повторился. Дальше выбираем по индексам.');
      }
      visitedBases.add(basisKey);

      let pivotCol = negativeCols[0];
      for (let i = 1; i < negativeCols.length; i += 1) {
        const col = negativeCols[i];
        if (useBlandRule) {
          if (col < pivotCol) pivotCol = col;
        } else {
          const cmp = estimates[col].compare(estimates[pivotCol]);
          if (cmp < 0 || (cmp === 0 && col < pivotCol)) pivotCol = col;
        }
      }

      const pivotColName = table.variableNames[pivotCol];
      const ratios = [];
      let pivotRow = -1;
      for (let r = 0; r < table.matrix.length; r += 1) {
        const elem = table.matrix[r][pivotCol];
        if (elem.sign > 0) {
          const ratio = table.right[r].over(elem);
          ratios.push(ratio);
          if (pivotRow === -1) {
            pivotRow = r;
          } else {
            const cmp = ratio.compare(ratios[pivotRow]);
            if (cmp < 0 || (cmp === 0 && table.basic[r] < table.basic[pivotRow])) {
              pivotRow = r;
            }
          }
        } else {
          ratios.push(null);
        }
      }

      if (pivotRow === -1) {
        const text = `В столбце ${pivotColName} нет положительных элементов: целевая функция не ограничена.`;
        table.record(title, text, { columnRatios: ratios });
        return 'unbounded';
      }

      const pivotRowName = table.variableNames[table.basic[pivotRow]];
      const pivotElement = table.matrix[pivotRow][pivotCol];
      const reason = useBlandRule ? 'правило Бланда' : `наименьшая Δ = ${estimates[pivotCol]}`;
      const explanation =
        `Ведущий столбец ${pivotColName} (${reason}). ` +
        `Ведущая строка ${pivotRowName} (min δ/a = ${ratios[pivotRow]}). ` +
        `Ведущий элемент ${pivotElement}.`;

      table.record(title, explanation, {
        columnRatios: ratios,
        pivot: [pivotRow, pivotCol],
      });
      table.recalculateTableau(pivotRow, pivotCol);
      title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
    }

    table.record(title, 'Достигнут предел пересчётов.');
    return 'limit';
  }

  function runDualSimplex(table, title = 'Начальная таблица') {
    if (!allNonNegative(table.calculateEstimates())) {
      throw new Error('Для двойственного симплекса необходимы Δj ≥ 0.');
    }

    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const negativeRows = [];
      for (let r = 0; r < table.right.length; r += 1) {
        if (table.right[r].sign < 0) negativeRows.push(r);
      }

      if (negativeRows.length === 0) {
        table.record(title, 'Все δ ≥ 0 и Δ ≥ 0: решение найдено.');
        return 'optimal';
      }
      if (step === MAX_STEPS) break;

      const basisKey = getBasisKey(table.basic);
      if (!useBlandRule && visitedBases.has(basisKey)) {
        useBlandRule = true;
        table.note('Переход к правилу Бланда', 'Базис повторился. Дальше выбираем по индексам.');
      }
      visitedBases.add(basisKey);

      let pivotRow = negativeRows[0];
      for (let i = 1; i < negativeRows.length; i += 1) {
        const r = negativeRows[i];
        if (useBlandRule) {
          if (table.basic[r] < table.basic[pivotRow]) pivotRow = r;
        } else {
          const cmp = table.right[r].compare(table.right[pivotRow]);
          if (cmp < 0 || (cmp === 0 && table.basic[r] < table.basic[pivotRow])) pivotRow = r;
        }
      }

      const pivotRowName = table.variableNames[table.basic[pivotRow]];
      const estimates = table.calculateEstimates();
      const ratios = new Map();
      for (let i = 0; i < table.nonbasic.length; i += 1) {
        const col = table.nonbasic[i];
        const elem = table.matrix[pivotRow][col];
        if (elem.sign < 0) {
          ratios.set(col, estimates[col].over(elem));
        }
      }

      if (ratios.size === 0) {
        const text = `В строке ${pivotRowName} (δ < 0) нет отрицательных элементов: ограничения несовместны.`;
        table.record(title, text, { rowRatios: ratios });
        return 'infeasible';
      }

      let pivotCol = -1;
      let bestRatio = null;
      for (const [col, ratio] of ratios) {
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

      const pivotColName = table.variableNames[pivotCol];
      const pivotElement = table.matrix[pivotRow][pivotCol];
      const reason = useBlandRule ? 'правило Бланда' : `наименьшая δ = ${table.right[pivotRow]}`;
      const explanation =
        `Ведущая строка ${pivotRowName} (${reason}). ` +
        `Ведущий столбец ${pivotColName} (max Δ/a = ${ratios.get(pivotCol)}). ` +
        `Ведущий элемент ${pivotElement}.`;

      table.record(title, explanation, {
        rowRatios: ratios,
        pivot: [pivotRow, pivotCol],
      });
      table.recalculateTableau(pivotRow, pivotCol);
      title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
    }

    table.record(title, 'Достигнут предел пересчётов.');
    return 'limit';
  }

  function solveByArtificialBasis(problem) {
    const table = buildInitialTableau(problem, true);
    const originalPrices = table.prices.slice();

    if (table.artificial.size === 0) {
      const status = runPrimalSimplex(table, 'Искусственные переменные не нужны. Начальная таблица');
      return { table, status };
    }

    const phaseOnePrices = [];
    for (let col = 0; col < table.prices.length; col += 1) {
      phaseOnePrices.push(table.artificial.has(col) ? one.negate() : zero);
    }
    table.prices = phaseOnePrices;

    const phaseOneStatus = runPrimalSimplex(
      table,
      'Фаза I: f(x, w) → max',
      'Все Δ ≥ 0 и δ ≥ 0: фаза I завершена.',
    );
    if (phaseOneStatus !== 'optimal') {
      return { table, status: 'limit' };
    }

    const phaseOneValue = table.calculateObjective();
    if (phaseOneValue.sign !== 0) {
      table.note('Фаза I завершена', `f(x, w) = ${phaseOneValue} < 0: допустимого плана нет.`);
      return { table, status: 'infeasible' };
    }

    let row = 0;
    while (row < table.basic.length) {
      const basicCol = table.basic[row];
      if (table.artificial.has(basicCol)) {
        let enteringCol = -1;
        for (let i = 0; i < table.nonbasic.length; i += 1) {
          const col = table.nonbasic[i];
          if (!table.artificial.has(col) && table.matrix[row][col].sign !== 0) {
            if (enteringCol === -1 || col < enteringCol) enteringCol = col;
          }
        }

        if (enteringCol === -1) {
          const originalRowNumber = table.originalRows[row] + 1;
          table.note(
            `Удаляем зависимое ограничение №${originalRowNumber}`,
            'Строка нулевая по настоящим переменным.',
          );
          table.dropRow(row);
          continue;
        }

        const leavingName = table.variableNames[basicCol];
        const enteringName = table.variableNames[enteringCol];
        table.recalculateTableau(row, enteringCol);
        table.record(
          `Убираем ${leavingName} из базиса`,
          `${leavingName} заменяется на ${enteringName}.`,
        );
      }
      row += 1;
    }

    table.switchToPhaseTwo(originalPrices);
    const status = runPrimalSimplex(table, 'Фаза II: таблица без W, Δ по исходной целевой функции');
    return { table, status };
  }

  class StabilityTableau {
    constructor(matrix, right, prices, variableNames, basic, rowSigns, artificial, constant) {
      this.matrix = matrix;
      this.right = right;
      this.prices = prices;
      this.variableNames = variableNames;
      this.basic = basic;
      this.artificial = artificial;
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
        const transformRow = [];
        for (let c = 0; c < right.length; c += 1) {
          transformRow.push(r === c ? rowSigns[r] : zero);
        }
        this.rowTransform.push(transformRow);
      }

      this.steps = [];
      this.canonical = canonicalForm(this);
    }

    getBasicPrices() {
      const result = [];
      for (let r = 0; r < this.basic.length; r += 1) {
        result.push(this.prices[this.basic[r]]);
      }
      return result;
    }

    calculateEstimates() {
      const basicPrices = this.getBasicPrices();
      const estimates = [];
      for (let col = 0; col < this.prices.length; col += 1) {
        let sum = zero;
        for (let r = 0; r < this.matrix.length; r += 1) {
          sum = sum.plus(basicPrices[r].times(this.matrix[r][col]));
        }
        estimates.push(sum.minus(this.prices[col]));
      }
      return estimates;
    }

    calculateObjective() {
      return dotProduct(this.getBasicPrices(), this.right).plus(this.constant);
    }

    note(title, explanation) {
      this.steps.push({ title, explanation });
    }

    record(title, explanation, options = {}) {
      const estimates = this.calculateEstimates();
      const value = this.calculateObjective();
      this.steps.push(tableauSnapshot(this, title, explanation, estimates, value, options));
    }

    recalculateTableau(pivotRow, pivotCol) {
      const pivot = this.matrix[pivotRow][pivotCol];
      if (!pivot.sign) throw new Error('Нулевой разрешающий элемент.');

      const colCount = this.matrix[pivotRow].length;
      const origRowCount = this.rowTransform[pivotRow].length;

      const newPivotRow = [];
      for (let col = 0; col < colCount; col += 1) {
        newPivotRow.push(this.matrix[pivotRow][col].over(pivot));
      }
      const newPivotRight = this.right[pivotRow].over(pivot);
      const newPivotTransform = [];
      for (let c = 0; c < origRowCount; c += 1) {
        newPivotTransform.push(this.rowTransform[pivotRow][c].over(pivot));
      }

      for (let r = 0; r < this.matrix.length; r += 1) {
        if (r === pivotRow) continue;
        const factor = this.matrix[r][pivotCol];
        if (!factor.sign) continue;

        const updatedRow = [];
        for (let col = 0; col < colCount; col += 1) {
          updatedRow.push(this.matrix[r][col].minus(factor.times(newPivotRow[col])));
        }
        this.matrix[r] = updatedRow;
        this.right[r] = this.right[r].minus(factor.times(newPivotRight));

        const updatedTransform = [];
        for (let c = 0; c < origRowCount; c += 1) {
          updatedTransform.push(this.rowTransform[r][c].minus(factor.times(newPivotTransform[c])));
        }
        this.rowTransform[r] = updatedTransform;
      }

      this.matrix[pivotRow] = newPivotRow;
      this.right[pivotRow] = newPivotRight;
      this.rowTransform[pivotRow] = newPivotTransform;

      const freePos = this.nonbasic.indexOf(pivotCol);
      this.nonbasic[freePos] = this.basic[pivotRow];
      this.basic[pivotRow] = pivotCol;
    }

    extractPoint() {
      const point = [];
      for (let col = 0; col < this.prices.length; col += 1) {
        point.push(zero);
      }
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

      const newMatrix = [];
      for (let r = 0; r < this.matrix.length; r += 1) {
        const newRow = [];
        for (let i = 0; i < keptCols.length; i += 1) {
          newRow.push(this.matrix[r][keptCols[i]]);
        }
        newMatrix.push(newRow);
      }
      this.matrix = newMatrix;

      const newPrices = [];
      const newNames = [];
      for (let i = 0; i < keptCols.length; i += 1) {
        const oldCol = keptCols[i];
        newPrices.push(originalPrices[oldCol]);
        newNames.push(this.variableNames[oldCol]);
      }
      this.prices = newPrices;
      this.variableNames = newNames;

      const newBasic = [];
      for (let r = 0; r < this.basic.length; r += 1) {
        newBasic.push(newIndexByOld.get(this.basic[r]));
      }
      this.basic = newBasic;

      const newNonbasic = [];
      for (let i = 0; i < this.nonbasic.length; i += 1) {
        const oldCol = this.nonbasic[i];
        if (newIndexByOld.has(oldCol)) newNonbasic.push(newIndexByOld.get(oldCol));
      }
      this.nonbasic = newNonbasic;
      this.artificial.clear();
    }
  }

  function buildInitialTableau(problem, feasibleStart) {
    const rowCount = problem.bounds.length;
    const originalVarCount = problem.objective.length;

    const variableNames = [];
    const prices = [];
    for (let col = 0; col < originalVarCount; col += 1) {
      variableNames.push(`x${col + 1}`);
      prices.push(problem.sense === 'max' ? problem.objective[col] : problem.objective[col].negate());
    }

    const basic = [];
    const rowSigns = [];
    const matrix = [];
    const right = [];

    for (let r = 0; r < rowCount; r += 1) {
      basic.push(-1);
      const signFactor = chooseRowSign(problem, r, originalVarCount, feasibleStart);
      rowSigns.push(signFactor);

      const scaledRow = [];
      for (let col = 0; col < originalVarCount; col += 1) {
        scaledRow.push(problem.constraints[r][col].times(signFactor));
      }
      matrix.push(scaledRow);
      right.push(problem.bounds[r].times(signFactor));
    }

    const artificial = new Set();

    function addColumn(name, targetRow, coeff) {
      const colIndex = variableNames.length;
      variableNames.push(name);
      prices.push(zero);
      for (let r = 0; r < rowCount; r += 1) {
        matrix[r].push(r === targetRow ? coeff : zero);
      }
      return colIndex;
    }

    for (let r = 0; r < rowCount; r += 1) {
      let sign = problem.relations[r];
      if (rowSigns[r].sign < 0) sign = FLIPPED_SIGN[sign];
      if (sign === '=') continue;

      const coeff = sign === '<=' ? one : one.negate();
      const col = addColumn(`x${variableNames.length + 1}`, r, coeff);
      if (sign === '<=') basic[r] = col;
    }

    for (let r = 0; r < rowCount; r += 1) {
      if (basic[r] !== -1) continue;

      for (let col = 0; col < originalVarCount; col += 1) {
        const elem = matrix[r][col];
        if (elem.sign > 0 && isUnitColumn(matrix, r, col)) {
          for (let c = 0; c < matrix[r].length; c += 1) {
            matrix[r][c] = matrix[r][c].over(elem);
          }
          right[r] = right[r].over(elem);
          rowSigns[r] = rowSigns[r].over(elem);
          basic[r] = col;
          break;
        }
      }

      if (basic[r] !== -1) continue;
      if (!feasibleStart) return null;

      const col = addColumn(`W${artificial.size + 1}`, r, one);
      basic[r] = col;
      artificial.add(col);
    }

    return new StabilityTableau(
      matrix,
      right,
      prices,
      variableNames,
      basic,
      rowSigns,
      artificial,
      problem.constant ?? zero,
    );
  }

  function chooseRowSign(problem, row, originalVarCount, feasibleStart) {
    if (feasibleStart) {
      return problem.bounds[row].sign < 0 ? one.negate() : one;
    }
    const relation = problem.relations[row];
    if (relation === '>=') return one.negate();
    if (relation !== '=') return one;

    for (let col = 0; col < originalVarCount; col += 1) {
      const elem = problem.constraints[row][col];
      if (elem.sign !== 0 && isUnitColumn(problem.constraints, row, col)) {
        return elem.sign > 0 ? one : one.negate();
      }
    }
    return one;
  }

  function isUnitColumn(matrix, targetRow, col) {
    for (let r = 0; r < matrix.length; r += 1) {
      if (r !== targetRow && matrix[r][col].sign !== 0) return false;
    }
    return true;
  }

  function allNonNegative(values) {
    for (let i = 0; i < values.length; i += 1) {
      if (values[i].sign < 0) return false;
    }
    return true;
  }

  function getBasisKey(basic) {
    const copy = basic.slice().sort((a, b) => a - b);
    return copy.join(',');
  }

  function buildResult(problem, table, status, route) {
    if (status !== 'optimal') {
      return { table, status, route, point: [], value: null };
    }
    const point = table.extractPoint().slice(0, problem.objective.length);
    const value = dotProduct(problem.objective, point);
    return { table, status, route, point, value };
  }

  function dotProduct(left, right) {
    let total = zero;
    for (let i = 0; i < left.length; i += 1) {
      total = total.plus(left[i].times(right[i]));
    }
    return total;
  }

  return { run };
})();
