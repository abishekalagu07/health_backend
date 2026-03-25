# Health Oracle Backend Server

This is the backend server for the Health Oracle application. It handles report submissions and stores them in a local SQLite database.

## Prerequisites

- Node.js installed on your system.

## Setup & Run

1.  Open a terminal in this directory:
    ```bash
    cd C:\vsdemofile\health\backend
    ```

2.  Install dependencies:
    ```bash
    npm install
    ```

3.  Start the server:
    ```bash
    npm start
    ```

The server will run on `http://localhost:5000`.

## API Endpoints

-   **POST /api/submit-report**: Submit a new symptom report.
-   **GET /api/reports**: Get all submitted reports (ordered by date).
-   **PUT /api/reports/:id/status**: Update the status of a report (e.g., Verify/Reject).
