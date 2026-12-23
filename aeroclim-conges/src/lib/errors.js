'use strict';

/** Erreur destinée à l'utilisateur : le message est affiché tel quel dans l'application. */
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fail = (status, message) => {
  throw new HttpError(status, message);
};

module.exports = { HttpError, fail };
