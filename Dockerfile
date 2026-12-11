FROM python:3.12-slim
WORKDIR /app
COPY pyproject.toml README.md LICENSE ./
COPY conclave ./conclave
COPY examples ./examples
RUN pip install --no-cache-dir ".[postgres]"
RUN useradd --create-home conclave
USER conclave
ENV CONCLAVE_HOST=0.0.0.0 PORT=8233
EXPOSE 8233
# The same image runs the API (default) or a worker:
#   docker run ... conclave worker examples.quickstart:engine
CMD ["conclave", "server"]
