// Транспортная задача (метод потенциалов)

const TRANSPORT_MAX_STEPS = 400;

function runTransportMethod(data) {
  labProblem.dimensions(data.costs, data.supply, data.demand, 30);

  const costs = data.costs.map((row, i) =>
    row.map((val, j) => labMath.number(val, `Тариф A${i + 1}, B${j + 1}`)),
  );
  const supply = data.supply.map((val, i) => labMath.number(val, `Запас A${i + 1}`));
  const demand = data.demand.map((val, j) => labMath.number(val, `Потребность B${j + 1}`));

  const result = solveTransport(costs, supply, demand, data.initial ?? 'northwest');
  return labReports.response(result.status, result.message, labReports.transportReport(result), {
    value: String(result.cost),
  });
}

function solveTransport(costs, supply, demand, method) {
  if (supply.some(v => v.sign < 0) || demand.some(v => v.sign < 0)) {
    throw new Error('Запасы и потребности не могут быть отрицательными.');
  }
  if (method !== 'northwest' && method !== 'least_cost') {
    throw new Error('Выберите способ построения начального плана.');
  }

  const dummy = balanceTask(costs, supply, demand);
  const rowCount = supply.length;
  const colCount = demand.length;
  const allCells = [];
  for (let r = 0; r < rowCount; r += 1) {
    for (let c = 0; c < colCount; c += 1) {
      allCells.push([r, c]);
    }
  }

  // basis хранит числовые ключи (r * colCount + c) для надёжного поиска в Set
  const { plan, basis } = buildInitialPlan(costs, supply, demand, method, allCells);
  let currentCost = calculateTotalCost(plan, costs);

  const steps = [];
  const toCoords = key => [Math.floor(key / colCount), key % colCount];

  function saveStep(title, comment, potentialData = {}, cycle = []) {
    steps.push({
      title,
      comment,
      ...potentialData,
      cycle,
      plan: plan.map(row => row.slice()),
      basis: [...basis].map(toCoords),
      cost: currentCost,
    });
  }

  const methodLabel = method === 'northwest'
    ? 'Метод северо-западного угла.'
    : 'Метод минимальной стоимости.';
  saveStep(
    'Начальный план',
    `${methodLabel} При необходимости базис дополнен нулевыми клетками до дерева.`,
  );

  let status = 'limit';
  for (let step = 0; step <= TRANSPORT_MAX_STEPS; step += 1) {
    const potentialData = calculatePotentials(costs, basis, colCount);
    const { estimates } = potentialData;

    const improvingCells = allCells.filter(
      ([r, c]) => !basis.has(r * colCount + c) && estimates[r][c].sign < 0,
    );

    if (improvingCells.length === 0) {
      saveStep(
        'Оптимальный план',
        'Все оценки свободных клеток Δij = cij − ui − vj ≥ 0.',
        potentialData,
      );
      status = 'optimal';
      break;
    }
    if (step === TRANSPORT_MAX_STEPS) {
      saveStep('Последний план', 'Достигнут предел пересчётов.', potentialData);
      break;
    }

    const entering = chooseEnteringCell(improvingCells, estimates, colCount);
    const [enterRow, enterCol] = entering;
    const cycle = findCycle(basis, entering, rowCount, colCount);
    const leaving = chooseLeavingCell(cycle, plan, colCount);
    const [leaveRow, leaveCol] = leaving;
    const shiftAmount = plan[leaveRow][leaveCol];

    const nextCost = currentCost.plus(shiftAmount.times(estimates[enterRow][enterCol]));

    saveStep(
      `Итерация ${step + 1}: ввод A${enterRow + 1}–B${enterCol + 1}`,
      `Δ(${enterRow + 1},${enterCol + 1}) < 0; цикл +/−, θ = ${shiftAmount}. ` +
        `Из базиса вышла A${leaveRow + 1}–B${leaveCol + 1}. Стоимость: ${currentCost} → ${nextCost}.`,
      potentialData,
      cycle,
    );

    cycle.forEach(([r, c], i) => {
      plan[r][c] = i % 2 === 0 ? plan[r][c].plus(shiftAmount) : plan[r][c].minus(shiftAmount);
    });

    currentCost = nextCost;
    basis.delete(leaveRow * colCount + leaveCol);
    basis.add(enterRow * colCount + enterCol);
  }

  const message = status === 'optimal'
    ? 'Найден оптимальный план перевозок.'
    : 'Достигнут предел итераций; оптимальность не установлена.';

  return { status, message, plan, cost: currentCost, costs, supply, demand, steps, dummy };
}

function balanceTask(costs, supply, demand) {
  const diff = sumArray(supply).minus(sumArray(demand));

  if (diff.sign < 0) {
    const missing = diff.negate();
    supply.push(missing);
    costs.push(Array.from({ length: demand.length }, () => labMath.zero));
    return `Добавлен фиктивный поставщик A${supply.length} с запасом ${missing} и тарифами 0.`;
  }
  if (diff.sign > 0) {
    demand.push(diff);
    costs.forEach(row => row.push(labMath.zero));
    return `Добавлен фиктивный потребитель B${demand.length} с потребностью ${diff} и тарифами 0.`;
  }
  return '';
}

function buildInitialPlan(costs, supply, demand, method, allCells) {
  const stock = supply.slice();
  const needs = demand.slice();
  const rowCount = supply.length;
  const colCount = demand.length;

  const plan = Array.from({ length: rowCount }, () =>
    Array.from({ length: colCount }, () => labMath.zero),
  );
  const basis = new Set();

  const ship = ([r, c]) => {
    const amount = stock[r].compare(needs[c]) <= 0 ? stock[r] : needs[c];
    plan[r][c] = amount;
    basis.add(r * colCount + c);
    stock[r] = stock[r].minus(amount);
    needs[c] = needs[c].minus(amount);
  };

  if (method === 'northwest') {
    let r = 0;
    let c = 0;
    while (r < rowCount && c < colCount) {
      ship([r, c]);
      if (!stock[r].sign) r += 1;
      if (!needs[c].sign) c += 1;
    }
  } else {
    const sortedCells = allCells.slice().sort((a, b) => {
      const byCost = costs[a[0]][a[1]].compare(costs[b[0]][b[1]]);
      if (byCost !== 0) return byCost;
      return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
    });

    for (const cell of sortedCells) {
      if (stock[cell[0]].sign && needs[cell[1]].sign) ship(cell);
    }
  }

  if (stock.some(v => v.sign) || needs.some(v => v.sign)) {
    throw new Error('Не удалось распределить весь груз.');
  }

  completeBasisToTree(basis, allCells, rowCount, colCount);
  return { plan, basis };
}

function completeBasisToTree(basis, allCells, rowCount, colCount) {
  const totalNodes = rowCount + colCount;
  const parent = Array.from({ length: totalNodes }, (_, i) => i);

  const findRoot = node => {
    while (node !== parent[node]) {
      parent[node] = parent[parent[node]];
      node = parent[node];
    }
    return node;
  };

  for (const key of basis) {
    const r = Math.floor(key / colCount);
    const c = key % colCount;
    parent[findRoot(rowCount + c)] = findRoot(r);
  }

  for (const [r, c] of allCells) {
    if (basis.size === totalNodes - 1) break;
    const supplierRoot = findRoot(r);
    const consumerRoot = findRoot(rowCount + c);
    if (supplierRoot !== consumerRoot) {
      parent[consumerRoot] = supplierRoot;
      basis.add(r * colCount + c);
    }
  }

  if (basis.size !== totalNodes - 1) {
    throw new Error('Начальный транспортный базис не является деревом.');
  }
}

function calculatePotentials(costs, basis, colCount) {
  const rowCount = costs.length;
  const suppliers = new Array(rowCount).fill(null);
  const consumers = new Array(colCount).fill(null);
  suppliers[0] = labMath.zero;

  const basisCoords = [...basis].map(key => [Math.floor(key / colCount), key % colCount]);

  for (let pass = 0; pass < rowCount + colCount; pass += 1) {
    let changed = false;
    for (const [r, c] of basisCoords) {
      if (suppliers[r] !== null && consumers[c] === null) {
        consumers[c] = costs[r][c].minus(suppliers[r]);
        changed = true;
      } else if (consumers[c] !== null && suppliers[r] === null) {
        suppliers[r] = costs[r][c].minus(consumers[c]);
        changed = true;
      }
    }
    if (!changed) break;
  }

  if (suppliers.includes(null) || consumers.includes(null)) {
    throw new Error('Транспортный базис не связан.');
  }

  const estimates = costs.map((row, r) =>
    row.map((cost, c) => cost.minus(suppliers[r]).minus(consumers[c])),
  );

  return { suppliers, consumers, estimates };
}

function findCycle(basis, entering, rowCount, colCount) {
  const graph = Array.from({ length: rowCount + colCount }, () => []);

  for (const key of basis) {
    const r = Math.floor(key / colCount);
    const c = key % colCount;
    const supplierNode = r;
    const consumerNode = rowCount + c;
    const cell = [r, c];
    graph[supplierNode].push({ node: consumerNode, cell });
    graph[consumerNode].push({ node: supplierNode, cell });
  }

  const startNode = rowCount + entering[1];
  const finishNode = entering[0];
  const queue = [startNode];
  const previous = new Map([[startNode, null]]);

  for (let i = 0; i < queue.length; i += 1) {
    const current = queue[i];
    if (current === finishNode) break;

    for (const next of graph[current]) {
      if (!previous.has(next.node)) {
        previous.set(next.node, { from: current, cell: next.cell });
        queue.push(next.node);
      }
    }
  }

  if (!previous.has(finishNode)) {
    throw new Error('Нет пути для цикла перевозок.');
  }

  const path = [];
  for (let cur = finishNode; cur !== startNode; cur = previous.get(cur).from) {
    path.push(previous.get(cur).cell);
  }

  path.reverse();
  return [entering, ...path];
}

function cellOrder(cell, colCount) {
  return cell[0] * colCount + cell[1];
}

function isBetterCell(candidate, best, getVal, colCount) {
  const cmp = getVal(candidate).compare(getVal(best));
  return cmp < 0 || (cmp === 0 && cellOrder(candidate, colCount) < cellOrder(best, colCount));
}

function chooseEnteringCell(candidates, estimates, colCount) {
  return candidates.reduce((best, cell) =>
    (isBetterCell(cell, best, ([r, c]) => estimates[r][c], colCount) ? cell : best),
  );
}

function chooseLeavingCell(cycle, plan, colCount) {
  let best = cycle[1];
  for (let i = 3; i < cycle.length; i += 2) {
    if (isBetterCell(cycle[i], best, ([r, c]) => plan[r][c], colCount)) {
      best = cycle[i];
    }
  }
  return best;
}

function calculateTotalCost(plan, costs) {
  return plan.reduce(
    (total, row, r) => row.reduce((acc, val, c) => acc.plus(val.times(costs[r][c])), total),
    labMath.zero,
  );
}

function sumArray(values) {
  return values.reduce((acc, val) => acc.plus(val), labMath.zero);
}

globalThis.labTransport = { run: runTransportMethod };
