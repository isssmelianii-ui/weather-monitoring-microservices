# System Architecture Diagram

Frontend (React + Vite :5173) --REST+JWT--> API Gateway (:8000)
API Gateway --REST+X-Request-Id--> Weather Service (:5001) & Subscription Service (:5002)
Weather Service --Timeout/Retry/CB--> Open-Meteo API
Weather Service --Snapshots/Cache--> MongoDB
Subscription Service --Users/Subs/Notifs--> MySQL
Weather Service --Publish weather.updated--> RabbitMQ --Consume--> Subscription Service
