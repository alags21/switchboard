import { parseWindowsBattery, parseMacBattery, parseLinuxBattery, BATTERY_SCRIPT } from './battery';

describe('parseWindowsBattery', () => {
  // Recorded on a Windows 11 laptop with the BATTERY_SCRIPT query.
  it('reads a charging battery', () => {
    expect(
      parseWindowsBattery('{"percent":91,"online":true,"charging":true,"dischargeMw":0,"chargeMw":15900}'),
    ).toEqual({ percent: 91, charging: true });
  });

  it('reads a draining battery with its power draw in watts', () => {
    expect(
      parseWindowsBattery('{"percent":78,"online":false,"charging":false,"dischargeMw":39500,"chargeMw":0}'),
    ).toEqual({ percent: 78, charging: false, drainW: 39.5 });
  });

  it('treats plugged in but not charging (full) as not draining', () => {
    expect(parseWindowsBattery('{"percent":100,"online":true,"charging":false,"dischargeMw":0,"chargeMw":0}')).toEqual({
      percent: 100,
      charging: false,
    });
  });

  it('returns null without a battery (desktop) or on bad output', () => {
    expect(
      parseWindowsBattery('{"percent":null,"online":null,"charging":null,"dischargeMw":null,"chargeMw":null}'),
    ).toBeNull();
    expect(parseWindowsBattery('')).toBeNull();
    expect(parseWindowsBattery('Get-CimInstance : Access denied')).toBeNull();
  });

  it('queries both WMI classes the parser needs', () => {
    expect(BATTERY_SCRIPT).toContain('BatteryStatus');
    expect(BATTERY_SCRIPT).toContain('Win32_Battery');
  });
});

describe('parseMacBattery', () => {
  it('reads pmset output', () => {
    const out =
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=123)\t64%; discharging; 3:12 remaining present: true\n";
    expect(parseMacBattery(out)).toEqual({ percent: 64, charging: false });
    const ac =
      "Now drawing from 'AC Power'\n -InternalBattery-0 (id=123)\t80%; charging; 0:50 remaining present: true\n";
    expect(parseMacBattery(ac)).toEqual({ percent: 80, charging: true });
  });

  it('returns null without a battery', () => {
    expect(parseMacBattery("Now drawing from 'AC Power'\n")).toBeNull();
  });
});

describe('parseLinuxBattery', () => {
  it('reads sysfs values, with power_now in microwatts', () => {
    expect(parseLinuxBattery({ capacity: '55\n', status: 'Discharging\n', power_now: '21500000\n' })).toEqual({
      percent: 55,
      charging: false,
      drainW: 21.5,
    });
    expect(parseLinuxBattery({ capacity: '90', status: 'Charging' })).toEqual({ percent: 90, charging: true });
  });

  it('returns null without capacity', () => {
    expect(parseLinuxBattery({})).toBeNull();
  });
});
