globalThis.labSimplex = (() => {
  const { zero, one } = labMath;
  const { parseProblem } = labProblem;
  const { linearResponse, tableauProof, canonicalForm, tableauSnapshot } = labReports;

  const MAX_STEPS = 300;
  const FLIPPED_SIGN = { '<=': '>=', '>=': '<=', '=': '=' };

  function run(data) {
    const problem = parseProblem(data);
    const result = solveSimplex(problem);

    let afterTables = [];
    if (result.status === 'optimal') {
      const lastEstimates = result.table.calculateEstimates();
      const nonbasicEstimates = [];
      for (let i = 0; i < result.table.nonbasic.length; i += 1) {
        const col = result.table.nonbasic[i];
        nonbasicEstimates.push(lastEstimates[col]);
      }
      afterTables = tableauProof(result.table.right, nonbasicEstimates);
    }

    return linearResponse(problem, result, { afterTables });
  }

  function solveSimplex(problem) {
    const table = buildInitialTableau(problem);
    if (!table) {
      throw new Error(
        'Не удалось построить начальный базис для прямого симплекса. ' +
        'Используйте метод искусственного базиса.',
      );
    }

    const status = runPrimalSimplex(table);
    return buildResult(problem, table, status, ['Прямой симплекс']);
  }

  // основной цикл прямого симплекс метода
  function runPrimalSimplex(table, title = 'Начальная таблица') {
    if (hasNegativeRightPart(table)) {
      throw new Error('Для прямого симплекса нужен допустимый начальный план.');
    }

    const visitedBases = new Set();
    let useBlandRule = false;

    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const estimates = table.calculateEstimates();

      // проверка на оптимальность если нет отрицательных оценок план оптимален
      const negativeColumns = findNegativeEstimateColumns(table, estimates);
      if (negativeColumns.length === 0) {
        table.record(title, 'Все Δ ≥ 0 и δ ≥ 0: решение найдено.');
        return 'optimal';
      }

      if (step === MAX_STEPS) {
        break;
      }

      // защита от зацикливания если базис повторился включаем правило бланда
      const basisKey = getBasisKey(table.basic);
      if (!useBlandRule && visitedBases.has(basisKey)) {
        useBlandRule = true;
        table.note('Переход к правилу Бланда', 'Базис повторился. Дальше выбираем по индексам.');
      }
      visitedBases.add(basisKey);

      // выбор ведущего столбца
      const pivotCol = choosePivotColumn(negativeColumns, estimates, useBlandRule);
      const pivotColName = table.variableNames[pivotCol];

      // расчет симплексных отношений и выбор ведущей строки
      const ratios = calculateColumnRatios(table, pivotCol);
      const pivotRow = choosePivotRow(table, ratios);

      // если в ведущем столбце нет положительных элементов функция не ограничена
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

      // пересчет таблицы и смена базиса
      table.recalculateTableau(pivotRow, pivotCol);
      title = `Пересчёт: ${pivotColName} ↔ ${pivotRowName}`;
    }

    table.record(title, 'Достигнут предел пересчётов.');
    return 'limit';
  }

  function hasNegativeRightPart(table) {
    for (let row = 0; row < table.right.length; row += 1) {
      if (table.right[row].sign < 0) {
        return true;
      }
    }
    return false;
  }

  function findNegativeEstimateColumns(table, estimates) {
    const result = [];
    for (let i = 0; i < table.nonbasic.length; i += 1) {
      const col = table.nonbasic[i];
      if (estimates[col].sign < 0) {
        result.push(col);
      }
    }
    return result;
  }

  function choosePivotColumn(candidates, estimates, useBlandRule) {
    let bestCol = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      const col = candidates[i];
      if (useBlandRule) {
        if (col < bestCol) {
          bestCol = col;
        }
      } else {
        const cmp = estimates[col].compare(estimates[bestCol]);
        if (cmp < 0 || (cmp === 0 && col < bestCol)) {
          bestCol = col;
        }
      }
    }
    return bestCol;
  }

  function calculateColumnRatios(table, pivotCol) {
    const ratios = [];
    for (let row = 0; row < table.matrix.length; row += 1) {
      const elem = table.matrix[row][pivotCol];
      if (elem.sign > 0) {
        ratios.push(table.right[row].over(elem));
      } else {
        ratios.push(null);
      }
    }
    return ratios;
  }

  function choosePivotRow(table, ratios) {
    let bestRow = -1;
    for (let row = 0; row < ratios.length; row += 1) {
      if (ratios[row] === null) {
        continue;
      }
      if (bestRow === -1) {
        bestRow = row;
        continue;
      }
      const cmp = ratios[row].compare(ratios[bestRow]);
      if (cmp < 0 || (cmp === 0 && table.basic[row] < table.basic[bestRow])) {
        bestRow = row;
      }
    }
    return bestRow;
  }

  function getBasisKey(basic) {
    const copy = basic.slice();
    copy.sort((a, b) => a - b);
    return copy.join(',');
  }

  class SimplexTableau {
    constructor(matrix, right, prices, variableNames, basic, constant) {
      this.matrix = matrix;
      this.right = right;
      this.prices = prices;
      this.variableNames = variableNames;
      this.basic = basic;
      this.constant = constant;
      this.nonbasic = [];

      for (let col = 0; col < prices.length; col += 1) {
        if (!basic.includes(col)) {
          this.nonbasic.push(col);
        }
      }

      this.steps = [];
      this.canonical = canonicalForm(this);
    }

    getBasicPrices() {
      const result = [];
      for (let row = 0; row < this.basic.length; row += 1) {
        result.push(this.prices[this.basic[row]]);
      }
      return result;
    }

    // расчет оценок дельта j как скалярное произведение cB на столбец минус cj
    calculateEstimates() {
      const basicPrices = this.getBasicPrices();
      const estimates = [];

      for (let col = 0; col < this.prices.length; col += 1) {
        let sum = zero;
        for (let row = 0; row < this.matrix.length; row += 1) {
          sum = sum.plus(basicPrices[row].times(this.matrix[row][col]));
        }
        estimates.push(sum.minus(this.prices[col]));
      }

      return estimates;
    }

    // текущее значение целевой функции
    calculateObjective() {
      const basicPrices = this.getBasicPrices();
      return dotProduct(basicPrices, this.right).plus(this.constant);
    }

    note(title, explanation) {
      this.steps.push({ title, explanation });
    }

    record(title, explanation, options = {}) {
      const estimates = this.calculateEstimates();
      const value = this.calculateObjective();
      this.steps.push(tableauSnapshot(this, title, explanation, estimates, value, options));
    }

    // пересчет симплекс таблицы методом гаусса жордана
    recalculateTableau(pivotRow, pivotCol) {
      const pivot = this.matrix[pivotRow][pivotCol];
      if (!pivot.sign) {
        throw new Error('Нулевой разрешающий элемент.');
      }

      const colCount = this.matrix[pivotRow].length;

      // делим ведущую строку на ведущий элемент
      const newPivotRow = [];
      for (let col = 0; col < colCount; col += 1) {
        newPivotRow.push(this.matrix[pivotRow][col].over(pivot));
      }
      const newPivotRight = this.right[pivotRow].over(pivot);

      // пересчитываем остальные строки обнуляя ведущий столбец
      for (let row = 0; row < this.matrix.length; row += 1) {
        if (row === pivotRow) {
          continue;
        }
        const factor = this.matrix[row][pivotCol];
        if (!factor.sign) {
          continue;
        }

        const updatedRow = [];
        for (let col = 0; col < colCount; col += 1) {
          const val = this.matrix[row][col].minus(factor.times(newPivotRow[col]));
          updatedRow.push(val);
        }
        this.matrix[row] = updatedRow;
        this.right[row] = this.right[row].minus(factor.times(newPivotRight));
      }

      this.matrix[pivotRow] = newPivotRow;
      this.right[pivotRow] = newPivotRight;

      // меняем местами базисную и свободную переменные
      const freePos = this.nonbasic.indexOf(pivotCol);
      this.nonbasic[freePos] = this.basic[pivotRow];
      this.basic[pivotRow] = pivotCol;
    }

    extractPoint() {
      const point = [];
      for (let col = 0; col < this.prices.length; col += 1) {
        point.push(zero);
      }
      for (let row = 0; row < this.basic.length; row += 1) {
        point[this.basic[row]] = this.right[row];
      }
      return point;
    }
  }

  // приведение задачи к каноническому виду и построение начальной таблицы
  function buildInitialTableau(problem) {
    const rowCount = problem.bounds.length;
    const originalVarCount = problem.objective.length;

    const variableNames = [];
    const prices = [];
    for (let col = 0; col < originalVarCount; col += 1) {
      variableNames.push(`x${col + 1}`);
      if (problem.sense === 'max') {
        prices.push(problem.objective[col]);
      } else {
        prices.push(problem.objective[col].negate());
      }
    }

    const basic = [];
    const rowSigns = [];
    for (let row = 0; row < rowCount; row += 1) {
      basic.push(-1);
      rowSigns.push(chooseRowSign(problem, row, originalVarCount));
    }

    const matrix = [];
    const right = [];
    for (let row = 0; row < rowCount; row += 1) {
      const scaledRow = [];
      for (let col = 0; col < originalVarCount; col += 1) {
        scaledRow.push(problem.constraints[row][col].times(rowSigns[row]));
      }
      matrix.push(scaledRow);
      right.push(problem.bounds[row].times(rowSigns[row]));
    }

    // добавляем балансовые переменные для неравенств
    for (let row = 0; row < rowCount; row += 1) {
      let sign = problem.relations[row];
      if (rowSigns[row].sign < 0) {
        sign = FLIPPED_SIGN[sign];
      }
      if (sign === '=') {
        continue;
      }

      const newCol = variableNames.length;
      variableNames.push(`x${newCol + 1}`);
      prices.push(zero);
      const coeff = sign === '<=' ? one : one.negate();

      for (let r = 0; r < rowCount; r += 1) {
        matrix[r].push(r === row ? coeff : zero);
      }
      if (sign === '<=') {
        basic[row] = newCol;
      }
    }

    // ищем готовые единичные столбцы для оставшихся строк
    for (let row = 0; row < rowCount; row += 1) {
      if (basic[row] !== -1) {
        continue;
      }

      for (let col = 0; col < originalVarCount; col += 1) {
        const elem = matrix[row][col];
        if (elem.sign > 0 && isUnitColumn(matrix, row, col)) {
          for (let c = 0; c < matrix[row].length; c += 1) {
            matrix[row][c] = matrix[row][c].over(elem);
          }
          right[row] = right[row].over(elem);
          basic[row] = col;
          break;
        }
      }

      if (basic[row] === -1) {
        return null;
      }
    }

    return new SimplexTableau(
      matrix,
      right,
      prices,
      variableNames,
      basic,
      problem.constant ?? zero,
    );
  }

  function chooseRowSign(problem, row, originalVarCount) {
    const relation = problem.relations[row];
    if (relation === '>=') {
      return one.negate();
    }
    if (relation !== '=') {
      return one;
    }

    for (let col = 0; col < originalVarCount; col += 1) {
      const elem = problem.constraints[row][col];
      if (elem.sign !== 0 && isUnitColumn(problem.constraints, row, col)) {
        return elem.sign > 0 ? one : one.negate();
      }
    }
    return one;
  }

  function isUnitColumn(matrix, targetRow, col) {
    for (let row = 0; row < matrix.length; row += 1) {
      if (row !== targetRow && matrix[row][col].sign !== 0) {
        return false;
      }
    }
    return true;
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
