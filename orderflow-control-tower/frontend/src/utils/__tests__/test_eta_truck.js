import assert from 'node:assert';
import { 
  ETA_TRUCK_CONFIG,
  getFranjaHoraria, 
  formatEtaSeconds, 
  calculateTruckEtaOffline
} from '../etaTruck.js';

console.log('🧪 Iniciando Suite de Pruebas Unitarias: etaTruck.js (FTL 40t)\n');

// ── Test 1: Clasificación de Franjas Horarias ──
console.log('▶ Test 1: getFranjaHoraria');
{
  // Lunes a las 08:30 (Laborable mañana -> punta)
  const fechaPuntaManana = new Date(2026, 8, 7, 8, 30);
  assert.strictEqual(getFranjaHoraria(fechaPuntaManana), 'punta');

  // Lunes a las 18:00 (Laborable tarde -> punta)
  const fechaPuntaTarde = new Date(2026, 8, 7, 18, 0);
  assert.strictEqual(getFranjaHoraria(fechaPuntaTarde), 'punta');

  // Lunes a las 12:00 (Laborable mediodía -> normal)
  const fechaNormal = new Date(2026, 8, 7, 12, 0);
  assert.strictEqual(getFranjaHoraria(fechaNormal), 'normal');

  // Lunes a las 03:00 (Laborable noche -> valle)
  const fechaValleNoche = new Date(2026, 8, 7, 3, 0);
  assert.strictEqual(getFranjaHoraria(fechaValleNoche), 'valle');

  // Sábado a las 10:00 (Fin de semana -> valle)
  const fechaSabado = new Date(2026, 8, 5, 10, 0);
  assert.strictEqual(getFranjaHoraria(fechaSabado), 'valle');

  // Domingo a las 18:00 (Fin de semana -> valle)
  const fechaDomingo = new Date(2026, 8, 6, 18, 0);
  assert.strictEqual(getFranjaHoraria(fechaDomingo), 'valle');

  console.log('  ✔ Franjas horarias validadas correctamente.');
}

// ── Test 2: Formateo de Salida (formatEtaSeconds) ──
console.log('\n▶ Test 2: formatEtaSeconds');
{
  assert.strictEqual(formatEtaSeconds(3600), '1 h 0 min');
  assert.strictEqual(formatEtaSeconds(2700), '45 min');
  assert.strictEqual(formatEtaSeconds(4500), '1 h 15 min');
  assert.strictEqual(formatEtaSeconds(125), '3 min'); // 2 min y 5 s redondea arriba a 3 min
  assert.strictEqual(formatEtaSeconds(0), '0 min');
  console.log('  ✔ Formateo de horas y minutos validado.');
}

// ── Test 3: Caso Ruta metropolitana corta (33 km, valle) ──
console.log('\n▶ Test 3: Ruta metropolitana corta (33 km, valle) [Rango esperado: 32 - 38 min]');
{
  const fechaValle = new Date(2026, 8, 7, 23, 0);
  const segundos = calculateTruckEtaOffline(33, { fecha: fechaValle });
  const minutos = Math.ceil(segundos / 60);
  console.log(`  - Resultado: ${minutos} min (${segundos} s, ${formatEtaSeconds(segundos)})`);
  assert.ok(minutos >= 32 && minutos <= 38, `Minutos (${minutos}) fuera del rango esperado [32, 38]`);
  console.log('  ✔ Caso 33 km valle verificado.');
}

// ── Test 4: Caso Efecto hora punta (33 km, punta) ──
console.log('\n▶ Test 4: Efecto hora punta (33 km, punta) [Rango esperado: 38 - 46 min o superior a valle]');
{
  const fechaPunta = new Date(2026, 8, 7, 8, 30);
  const segundosPunta = calculateTruckEtaOffline(33, { fecha: fechaPunta });
  const minutosPunta = Math.ceil(segundosPunta / 60);

  const fechaValle = new Date(2026, 8, 7, 23, 0);
  const segundosValle = calculateTruckEtaOffline(33, { fecha: fechaValle });

  console.log(`  - Resultado: ${minutosPunta} min (${segundosPunta} s, ${formatEtaSeconds(segundosPunta)})`);
  assert.ok(segundosPunta > segundosValle, 'El tiempo en hora punta debe ser estrictamente mayor que en hora valle');
  console.log('  ✔ Caso 33 km punta verificado.');
}

// ── Test 5: Caso Ruta metropolitana media (39 km, valle) ──
console.log('\n▶ Test 5: Ruta metropolitana media (39 km, valle) [Rango esperado: 35 - 42 min]');
{
  const fechaValle = new Date(2026, 8, 7, 23, 0);
  const segundos = calculateTruckEtaOffline(39, { fecha: fechaValle });
  const minutos = Math.ceil(segundos / 60);
  console.log(`  - Resultado: ${minutos} min (${segundos} s, ${formatEtaSeconds(segundos)})`);
  assert.ok(minutos >= 35 && minutos <= 42, `Minutos (${minutos}) fuera del rango esperado [35, 42]`);
  console.log('  ✔ Caso 39 km valle verificado.');
}

// ── Test 6: Caso Ruta muy corta en polígono (5 km, normal) ──
console.log('\n▶ Test 6: Ruta muy corta en polígono (5 km, normal) [Rango esperado: 10 - 14 min]');
{
  const fechaNormal = new Date(2026, 8, 7, 12, 0);
  const segundos = calculateTruckEtaOffline(5, { fecha: fechaNormal });
  const minutos = Math.ceil(segundos / 60);
  console.log(`  - Resultado: ${minutos} min (${segundos} s, ${formatEtaSeconds(segundos)})`);
  assert.ok(minutos >= 10 && minutos <= 14, `Minutos (${minutos}) fuera del rango esperado [10, 14]`);
  console.log('  ✔ Caso 5 km normal verificado.');
}

// ── Test 7: Caso Ruta de larga distancia (200 km, valle) ──
console.log('\n▶ Test 7: Ruta de larga distancia (200 km, valle) [Rango esperado: 140 - 160 min]');
{
  const fechaValle = new Date(2026, 8, 7, 23, 0);
  const segundos = calculateTruckEtaOffline(200, { fecha: fechaValle });
  const minutos = Math.ceil(segundos / 60);
  console.log(`  - Resultado: ${minutos} min (${segundos} s, ${formatEtaSeconds(segundos)})`);
  assert.ok(minutos >= 140 && minutos <= 160, `Minutos (${minutos}) fuera del rango esperado [140, 160]`);
  console.log('  ✔ Caso 200 km valle verificado.');
}

console.log('\n🎉 TODAS LAS PRUEBAS UNITARIAS DE ETA TRUCK 40t PASARON CON ÉXITO!');
