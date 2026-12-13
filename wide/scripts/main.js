import { system, world } from '@minecraft/server';
system.afterEvents.scriptEventReceive.subscribe(e => {
  if (e.id !== 'bs:sign') return;
  const [x, y, z] = e.message.split(' ').map(Number), b = world.getDimension('overworld').getBlock({ x, y, z });
  const s = b?.getComponent('minecraft:sign');
  console.warn(`BSSIGN ${x} ${y} ${z} ${b?.typeId} ${JSON.stringify(s ? s.getText() : null)}`);
});
