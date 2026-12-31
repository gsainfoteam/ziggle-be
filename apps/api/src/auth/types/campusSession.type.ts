export interface CampusSession {
  expiresAt: string;
}

export interface IssuedCampusSession extends CampusSession {
  token: string;
}
