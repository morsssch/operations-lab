globalThis.labTransport = (() => {
  const { zero, number } = labMath;
  const { dimensions } = labProblem;
  const { transportReport, response } = labReports;

  const MAX_STEPS = 400;

  function run(data) {
    dimensions(data.costs, data.supply, data.demand, 30);

    const costs = [];
    for (let i = 0; i < data.costs.length; i += 1) {
      const row = [];
      for (let j = 0; j < data.costs[i].length; j += 1) {
        row.push(number(data.costs[i][j], `Тариф A${i + 1}, B${j + 1}`));
      }
      costs.push(row);
    }

    const supply = [];
    for (let i = 0; i < data.supply.length; i += 1) {
      supply.push(number(data.supply[i], `Запас A${i + 1}`));
    }

    const demand = [];
    for (let j = 0; j < data.demand.length; j += 1) {
      demand.push(number(data.demand[j], `Потребность B${j + 1}`));
    }

    const method = data.initial ?? 'northwest';
    const result = solveTransport(costs, supply, demand, method);
    return response(result.status, result.message, transportReport(result), {
      value: String(result.cost),
    });
  }

  function solveTransport(costs, supply, demand, method) {
    for (let i = 0; i < supply.length; i += 1) {
      if (supply[i].sign < 0) {
        throw new Error('Запасы и потребности не могут быть отрицательными.');
      }
    }
    for (let j = 0; j < demand.length; j += 1) {
      if (demand[j].sign < 0) {
        throw new Error('Запасы и потребности не могут быть отрицательными.');
      }
    }
    if (method !== 'northwest' && method !== 'least_cost') {
      throw new Error('Выберите способ построения начального плана.');
    }

    // балансировка задачи если запасы не равны потребностям
    const dummy = balanceTask(costs, supply, demand);

    const rowCount = supply.length;
    const colCount = demand.length;
    const allCells = [];
    for (let r = 0; r < rowCount; r += 1) {
      for (let c = 0; c < colCount; c += 1) {
        allCells.push([r, c]);
      }
    }

    // построение начального опорного плана
    const { plan, basis } = buildInitialPlan(costs, supply, demand, method, allCells);

    const steps = [];
    const visitedBases = new Set();
    let useBlandRule = false;

    function saveStep(title, comment, potentialData = {}, cycle = []) {
      const planCopy = [];
      for (let r = 0; r < plan.length; r += 1) {
        planCopy.push(plan[r].slice());
      }
      steps.push({
        title,
        comment,
        ...potentialData,
        cycle,
        plan: planCopy,
        basis: [...basis],
        cost: calculateTotalCost(plan, costs),
      });
    }

    const methodLabel = method === 'northwest'
      ? 'Метод северо-западного угла.'
      : 'Метод минимальной стоимости.';
    saveStep(
      'Начальный план',
      methodLabel + ' При необходимости базис дополнен нулевыми клетками до дерева.',
    );

    // метод потенциалов
    let status = 'limit';
    for (let step = 0; step <= MAX_STEPS; step += 1) {
      const potentialData = calculatePotentials(costs, basis);
      const estimates = potentialData.estimates;

      // ищем свободные клетки с отрицательной оценкой
      const improvingCells = [];
      for (let i = 0; i < allCells.length; i += 1) {
        const cell = allCells[i];
        const r = cell[0];
        const c = cell[1];
        if (!basis.has(cell) && estimates[r][c].sign < 0) {
          improvingCells.push(cell);
        }
      }

      if (improvingCells.length === 0) {
        saveStep('Оптимальный план', 'Все оценки свободных клеток Δij = cij − ui − vj ≥ 0.', potentialData);
        status = 'optimal';
        break;
      }
      if (step === MAX_STEPS) {
        saveStep('Последний план', 'Достигнут предел пересчётов.', potentialData);
        break;
      }

      // проверка на повторение базиса
      const basisKey = getBasisKey(basis, colCount);
      const switched = !useBlandRule && visitedBases.has(basisKey);
      if (switched) {
        useBlandRule = true;
      }
      visitedBases.add(basisKey);

      const entering = chooseEnteringCell(improvingCells, estimates, colCount, useBlandRule);
      const enterRow = entering[0];
      const enterCol = entering[1];

      // строим цикл пересчета и находим минимальный груз в минусовых клетках
      const cycle = findCycle(basis, entering, rowCount, colCount);
      const leaving = chooseLeavingCell(cycle, plan, colCount);
      const leaveRow = leaving[0];
      const leaveCol = leaving[1];
      const shiftAmount = plan[leaveRow][leaveCol];

      const beforeCost = calculateTotalCost(plan, costs);
      const afterCost = beforeCost.plus(shiftAmount.times(estimates[enterRow][enterCol]));
      const ruleNote = switched ? 'Базис повторился. Применяем правило Бланда. ' : '';
      const explanation =
        ruleNote +
        `Δ(${enterRow + 1},${enterCol + 1}) < 0; цикл +/−, θ = ${shiftAmount}. ` +
        `Из базиса вышла A${leaveRow + 1}–B${leaveCol + 1}. Стоимость: ${beforeCost} → ${afterCost}.`;

      saveStep(
        `Итерация ${step + 1}: ввод A${enterRow + 1}–B${enterCol + 1}`,
        explanation,
        potentialData,
        cycle,
      );

      // перераспределяем груз по циклу со знаками плюс и минус
      for (let i = 0; i < cycle.length; i += 1) {
        const r = cycle[i][0];
        const c = cycle[i][1];
        if (i % 2 === 0) {
          plan[r][c] = plan[r][c].plus(shiftAmount);
        } else {
          plan[r][c] = plan[r][c].minus(shiftAmount);
        }
      }

      basis.delete(leaving);
      basis.add(entering);
    }

    const message = status === 'optimal'
      ? 'Найден оптимальный план перевозок.'
      : 'Достигнут предел итераций; оптимальность не установлена.';

    return {
      status,
      message,
      plan,
      cost: calculateTotalCost(plan, costs),
      costs,
      supply,
      demand,
      steps,
      dummy,
    };
  }

  function balanceTask(costs, supply, demand) {
    const totalSupply = sumArray(supply);
    const totalDemand = sumArray(demand);
    const diff = totalSupply.minus(totalDemand);

    if (diff.sign < 0) {
      const missing = diff.negate();
      supply.push(missing);
      const zeroRow = [];
      for (let j = 0; j < demand.length; j += 1) {
        zeroRow.push(zero);
      }
      costs.push(zeroRow);
      return `Добавлен фиктивный поставщик A${supply.length} с запасом ${missing} и тарифами 0.`;
    }

    if (diff.sign > 0) {
      demand.push(diff);
      for (let i = 0; i < costs.length; i += 1) {
        costs[i].push(zero);
      }
      return `Добавлен фиктивный потребитель B${demand.length} с потребностью ${diff} и тарифами 0.`;
    }

    return '';
  }

  function buildInitialPlan(costs, supply, demand, method, allCells) {
    const stock = supply.slice();
    const needs = demand.slice();
    const rowCount = supply.length;
    const colCount = demand.length;

    const plan = [];
    for (let r = 0; r < rowCount; r += 1) {
      const row = [];
      for (let c = 0; c < colCount; c += 1) {
        row.push(zero);
      }
      plan.push(row);
    }

    const basis = new Set();

    function ship(cell) {
      const r = cell[0];
      const c = cell[1];
      const amount = stock[r].compare(needs[c]) <= 0 ? stock[r] : needs[c];
      plan[r][c] = amount;
      basis.add(cell);
      stock[r] = stock[r].minus(amount);
      needs[c] = needs[c].minus(amount);
    }

    if (method === 'northwest') {
      // идем от левого верхнего угла вправо и вниз
      let r = 0;
      let c = 0;
      while (r < rowCount && c < colCount) {
        ship(allCells[r * colCount + c]);
        if (!stock[r].sign) r += 1;
        if (!needs[c].sign) c += 1;
      }
    } else {
      // сортируем клетки по возрастанию тарифа
      const sortedCells = allCells.slice();
      sortedCells.sort((a, b) => {
        const byCost = costs[a[0]][a[1]].compare(costs[b[0]][b[1]]);
        if (byCost !== 0) return byCost;
        if (a[0] !== b[0]) return a[0] - b[0];
        return a[1] - b[1];
      });

      for (let i = 0; i < sortedCells.length; i += 1) {
        const cell = sortedCells[i];
        if (stock[cell[0]].sign && needs[cell[1]].sign) {
          ship(cell);
        }
      }
    }

    for (let r = 0; r < stock.length; r += 1) {
      if (stock[r].sign) throw new Error('Не удалось распределить весь груз.');
    }
    for (let c = 0; c < needs.length; c += 1) {
      if (needs[c].sign) throw new Error('Не удалось распределить весь груз.');
    }

    completeBasisToTree(basis, allCells, rowCount, colCount);
    return { plan, basis };
  }

  // дополнение вырожденного базиса нулевыми клетками до m плюс n минус 1 без циклов
  function completeBasisToTree(basis, allCells, rowCount, colCount) {
    const totalNodes = rowCount + colCount;
    const parent = [];
    for (let i = 0; i < totalNodes; i += 1) {
      parent.push(i);
    }

    function findRoot(node) {
      let current = node;
      while (current !== parent[current]) {
        current = parent[current];
      }
      return current;
    }

    const candidates = [...basis, ...allCells];
    for (let i = 0; i < candidates.length; i += 1) {
      const cell = candidates[i];
      const supplierRoot = findRoot(cell[0]);
      const consumerRoot = findRoot(rowCount + cell[1]);
      if (supplierRoot === consumerRoot) {
        continue;
      }
      parent[consumerRoot] = supplierRoot;
      basis.add(cell);
    }

    if (basis.size !== totalNodes - 1) {
      throw new Error('Начальный транспортный базис не является деревом.');
    }
  }

  // вычисление потенциалов u и v и оценок свободных клеток
  function calculatePotentials(costs, basis) {
    const rowCount = costs.length;
    const colCount = costs[0].length;

    const suppliers = [];
    for (let r = 0; r < rowCount; r += 1) {
      suppliers.push(null);
    }
    const consumers = [];
    for (let c = 0; c < colCount; c += 1) {
      consumers.push(null);
    }

    suppliers[0] = zero;

    for (let pass = 0; pass < rowCount + colCount; pass += 1) {
      let changed = false;
      for (const cell of basis) {
        const r = cell[0];
        const c = cell[1];
        if (suppliers[r] !== null && consumers[c] === null) {
          consumers[c] = costs[r][c].minus(suppliers[r]);
          changed = true;
        }
        if (consumers[c] !== null && suppliers[r] === null) {
          suppliers[r] = costs[r][c].minus(consumers[c]);
          changed = true;
        }
      }
      if (!changed) break;
    }

    for (let r = 0; r < rowCount; r += 1) {
      if (suppliers[r] === null) throw new Error('Транспортный базис не связан.');
    }
    for (let c = 0; c < colCount; c += 1) {
      if (consumers[c] === null) throw new Error('Транспортный базис не связан.');
    }

    const estimates = [];
    for (let r = 0; r < rowCount; r += 1) {
      const row = [];
      for (let c = 0; c < colCount; c += 1) {
        row.push(costs[r][c].minus(suppliers[r]).minus(consumers[c]));
      }
      estimates.push(row);
    }

    return { suppliers, consumers, estimates };
  }

  // поиск замкнутого цикла пересчета через обход графа базисных клеток в ширину
  function findCycle(basis, entering, rowCount, colCount) {
    const graph = [];
    for (let i = 0; i < rowCount + colCount; i += 1) {
      graph.push([]);
    }

    for (const cell of basis) {
      const supplierNode = cell[0];
      const consumerNode = rowCount + cell[1];
      graph[supplierNode].push({ node: consumerNode, cell });
      graph[consumerNode].push({ node: supplierNode, cell });
    }

    const startNode = rowCount + entering[1];
    const finishNode = entering[0];
    const queue = [startNode];
    const previous = new Map();
    previous.set(startNode, null);

    for (let i = 0; i < queue.length; i += 1) {
      const current = queue[i];
      if (current === finishNode) break;

      const neighbors = graph[current];
      for (let j = 0; j < neighbors.length; j += 1) {
        const next = neighbors[j];
        if (previous.has(next.node)) continue;
        previous.set(next.node, { from: current, cell: next.cell });
        queue.push(next.node);
      }
    }

    if (!previous.has(finishNode)) {
      throw new Error('Нет пути для цикла перевозок.');
    }

    const path = [];
    let current = finishNode;
    while (current !== startNode) {
      const step = previous.get(current);
      path.push(step.cell);
      current = step.from;
    }

    path.reverse();
    return [entering, ...path];
  }

  function cellOrder(cell, colCount) {
    return cell[0] * colCount + cell[1];
  }

  function getBasisKey(basis, colCount) {
    const ids = [];
    for (const cell of basis) {
      ids.push(cellOrder(cell, colCount));
    }
    ids.sort((a, b) => a - b);
    return ids.join(',');
  }

  function chooseEnteringCell(candidates, estimates, colCount, useBlandRule) {
    let best = candidates[0];
    for (let i = 1; i < candidates.length; i += 1) {
      const cell = candidates[i];
      if (useBlandRule) {
        if (cellOrder(cell, colCount) < cellOrder(best, colCount)) {
          best = cell;
        }
      } else {
        const cmp = estimates[cell[0]][cell[1]].compare(estimates[best[0]][best[1]]);
        if (cmp < 0 || (cmp === 0 && cellOrder(cell, colCount) < cellOrder(best, colCount))) {
          best = cell;
        }
      }
    }
    return best;
  }

  function chooseLeavingCell(cycle, plan, colCount) {
    let best = cycle[1];
    for (let i = 3; i < cycle.length; i += 2) {
      const cell = cycle[i];
      const cmp = plan[cell[0]][cell[1]].compare(plan[best[0]][best[1]]);
      if (cmp < 0 || (cmp === 0 && cellOrder(cell, colCount) < cellOrder(best, colCount))) {
        best = cell;
      }
    }
    return best;
  }

  function calculateTotalCost(plan, costs) {
    let total = zero;
    for (let r = 0; r < plan.length; r += 1) {
      for (let c = 0; c < plan[r].length; c += 1) {
        total = total.plus(plan[r][c].times(costs[r][c]));
      }
    }
    return total;
  }

  function sumArray(values) {
    let total = zero;
    for (let i = 0; i < values.length; i += 1) {
      total = total.plus(values[i]);
    }
    return total;
  }

  return { run };
})();
