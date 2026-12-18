import type { OutputQuality, OutputRating } from "@ubyss/contract";

export type Observation = { machine: OutputQuality | null; human: OutputRating | null };
export type Evidence = OutputQuality & { human?: boolean };
const axes = ["requirements", "grounding", "creativity"] as const;
type Axis = typeof axes[number];

/** One calibration per workflow step and connection. Correct each reviewer and axis separately.
 * Humans replace the corresponding score on rated outputs. Only other outputs need correction. */
export function calibrator(observations: Observation[]) {
  const offsets = new Map<string, { sum: number; count: number }>();
  for (const { machine, human } of observations) {
    if (!machine || !human) continue;
    for (const axis of axes) {
      const a = machine[axis], b = human[axis];
      if (a === null || b === null) continue;
      const key = machine.judge + ":" + axis;
      const stat = offsets.get(key) ?? { sum: 0, count: 0 };
      stat.sum += b - a;
      stat.count++;
      offsets.set(key, stat);
    }
  }
  return ({ machine, human }: Observation): Evidence => {
    const corrected = (axis: Axis) => {
      if (human && human[axis] !== null) return human[axis];
      if (!machine || machine[axis] === null) return null;
      const stat = offsets.get(machine.judge + ":" + axis);
      // Five neutral pairs damp early feedback. Limit extrapolation to 20 points.
      const delta = stat ? Math.max(-20, Math.min(20, stat.sum / (5 + stat.count))) : 0;
      return Math.max(0, Math.min(100, machine[axis] + delta));
    };
    return { judge: machine?.judge ?? "human", human: !!human, requirements: corrected("requirements")!,
      creativity: corrected("creativity"), grounding: corrected("grounding") };
  };
}
