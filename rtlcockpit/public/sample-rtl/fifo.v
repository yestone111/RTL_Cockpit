// 简易同步 FIFO（深度 4）
module fifo (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [7:0] din,
    output reg  [7:0] dout
);
    reg [7:0] mem [0:3];
    reg [1:0] wr_ptr, rd_ptr;

    reg_val #(2) u_wr_ptr_reg (
        .clk   (clk),
        .rst_n (rst_n),
        .d     (wr_ptr + 2'd1),
        .q     ()
    );

    always @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            wr_ptr <= 2'd0;
            rd_ptr <= 2'd0;
            dout   <= 8'd0;
        end else begin
            mem[wr_ptr] <= din;
            dout <= mem[rd_ptr];
        end
    end
endmodule
