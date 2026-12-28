// Lets a drill make the code fail at a chosen point. Does nothing unless armed.
let armed: string | null = null;

export function armFailpoint(name: string): void {
  armed = name;
}

export function failpoint(name: string): void {
  if (armed === name) {
    armed = null; // fire once
    throw new Error(`simulated crash at ${name}`);
  }
}
